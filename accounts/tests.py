from io import StringIO
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import BusinessUnit, Company, CompanyBankAccount, DepartmentRequest, GLEntry
from .unit_ops_views import DepartmentRequestDetailAPIView, DepartmentRequestResolveAPIView, sync_salary_request_gl
from .views import GeneralLedgerAPIView


class SalaryRequestGLTests(TestCase):
    def setUp(self):
        self.company = Company.objects.create(name='Salary GL Test Company')
        self.unit = BusinessUnit.objects.get(company=self.company, unit_type='TRADING')
        self.request = DepartmentRequest.objects.create(
            company=self.company,
            from_unit=self.unit,
            request_no='REQ-0001',
            posting_date='2026-11-30',
            request_type='SALARY',
            title='Nov 2026 Worker Salary Sheet',
            amount='75.00',
            status='CLOSED',
            line_items=[{
                'worker_name': 'Sudhanshu Dev',
                'gross_amount': '100.00',
                'pf': '5.00',
                'pt': '2.00',
                'esi': '3.00',
                'advance_deduction': '10.00',
                'other_deductions': '5.00',
                'amount': '75.00',
                'payout_mode': 'UPI',
                'account_details': 'employee@bank',
            }],
        )

    def test_closed_salary_request_posts_balanced_attributed_accrual_and_payout_once(self):
        for account, debit, credit, unit in (
            ('Inter-Division Receivable', '75.00', '0.00', self.unit),
            ('Bank Account', '0.00', '75.00', self.unit),
            ('Worker Wages & Salary', '75.00', '0.00', self.unit),
            ('Inter-Division Payable', '0.00', '75.00', self.unit),
        ):
            GLEntry.objects.create(
                company=self.company,
                unit=unit,
                posting_date='2026-11-30',
                account=account,
                party_type='Division',
                party=self.unit.name,
                voucher_type='Request Settlement',
                voucher_no='REQ-0001',
                debit=debit,
                credit=credit,
            )

        created_rows = sync_salary_request_gl(self.request, include_payout=True)
        duplicate_rows = sync_salary_request_gl(self.request, include_payout=True)

        entries = GLEntry.objects.filter(
            company=self.company,
            voucher_no='REQ-0001',
            is_cancelled=False,
        )
        self.assertEqual(created_rows, 9)
        self.assertEqual(duplicate_rows, 0)
        self.assertEqual(entries.count(), 9)
        self.assertEqual(
            GLEntry.objects.filter(
                company=self.company,
                voucher_no='REQ-0001',
                voucher_type='Request Settlement',
                is_cancelled=True,
            ).count(),
            4,
        )
        accrual = entries.filter(voucher_type='Salary Sheet')
        payout = entries.filter(voucher_type='Salary Payout')
        self.assertEqual(accrual.count(), 7)
        self.assertEqual(payout.count(), 2)
        self.assertEqual(sum(row.debit for row in accrual), 100)
        self.assertEqual(sum(row.credit for row in accrual), 100)
        self.assertEqual(sum(row.debit for row in payout), 75)
        self.assertEqual(sum(row.credit for row in payout), 75)
        self.assertEqual(
            set(entries.values_list('unit_id', flat=True)),
            {self.unit.id},
        )
        self.assertEqual(
            set(entries.filter(party_type='Employee').values_list('party', flat=True)),
            {'Sudhanshu Dev'},
        )
        self.assertTrue(entries.filter(
            voucher_type='Salary Payout',
            account='Bank Account',
            remarks__icontains='UPI',
        ).exists())

    def test_approved_salary_request_does_not_post_until_paid(self):
        self.request.status = 'APPROVED'

        created_rows = sync_salary_request_gl(self.request)

        entries = GLEntry.objects.filter(
            company=self.company,
            voucher_no='REQ-0001',
            is_cancelled=False,
        )
        self.assertEqual(created_rows, 0)
        self.assertEqual(entries.count(), 0)
        self.assertFalse(entries.filter(voucher_type='Salary Payout').exists())

    def test_general_ledger_response_includes_employee_and_division_fields(self):
        self.request.status = 'APPROVED'
        sync_salary_request_gl(self.request, include_payout=True)
        self.assertEqual(GLEntry.objects.filter(company=self.company).count(), 9)
        user = get_user_model().objects.create_user(
            username='salary-ledger-viewer',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.is_approved = True
        user.profile.save()

        request = APIRequestFactory().get(
            '/api/accounts/general-ledger/',
            {'company_id': self.company.id},
        )
        force_authenticate(request, user=user)
        response = GeneralLedgerAPIView.as_view()(request)

        self.assertEqual(response.status_code, 200)
        entry = next(
            row for row in response.data
            if row['account'] == 'Salaries Payable' and row['party'] == 'Sudhanshu Dev'
        )
        self.assertEqual(entry['party'], 'Sudhanshu Dev')
        self.assertEqual(entry['party_type'], 'Employee')
        self.assertEqual(entry['unit_name'], self.unit.name)
        self.assertEqual(entry['division_name'], self.unit.name)
        self.assertIn('remarks', entry)

    def _pay_request(self, payout_mode, bank_account=None):
        self.request.status = 'APPROVED'
        self.request.save(update_fields=['status'])
        self.request.line_items[0]['payout_mode'] = payout_mode
        self.request.save(update_fields=['line_items'])
        user = get_user_model().objects.create_user(
            username=f'salary-payer-{payout_mode.lower()}',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()
        body = {'action': 'PAY_SALARY'}
        if bank_account:
            body['bank_account_id'] = bank_account.id
        request = APIRequestFactory().post(
            f'/api/accounts/requests/{self.request.id}/resolve/?company_id={self.company.id}',
            body,
            format='json',
        )
        force_authenticate(request, user=user)
        return DepartmentRequestResolveAPIView.as_view()(request, pk=self.request.id)

    def test_salary_pay_posts_balanced_worker_entries_from_selected_unit_bank(self):
        bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='Trading Bank',
            opening_balance='200.00',
        )

        response = self._pay_request('UPI', bank)

        self.assertEqual(response.status_code, 200)
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'COMPLETED_PAID')
        entries = GLEntry.objects.filter(
            company=self.company,
            voucher_no=self.request.request_no,
            is_cancelled=False,
        )
        self.assertEqual(entries.filter(voucher_type='Salary Sheet').count(), 7)
        self.assertEqual(entries.filter(voucher_type='Salary Payout').count(), 2)
        self.assertTrue(entries.filter(
            voucher_type='Salary Payout',
            account=bank.ledger_name,
            credit='75.00',
            party='Sudhanshu Dev',
            party_type='Employee',
        ).exists())

    def test_salary_pay_blocks_cash_when_petty_cash_is_insufficient(self):
        response = self._pay_request('CASH')

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.data['error'],
            'Insufficient Unit Petty Cash balance. Withdraw cash from Unit Bank first.',
        )
        self.assertFalse(GLEntry.objects.filter(company=self.company).exists())
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'APPROVED')

    def test_salary_pay_blocks_bank_when_selected_unit_bank_is_insufficient(self):
        bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='Trading Bank',
        )

        response = self._pay_request('UPI', bank)

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.data['error'],
            'Insufficient balance in selected Unit Bank account.',
        )
        self.assertFalse(GLEntry.objects.filter(company=self.company).exists())
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'APPROVED')

    def test_salary_unit_bank_funding_does_not_post_salary_or_change_request_to_paid(self):
        head_office = BusinessUnit.objects.get(company=self.company, unit_type='HO')
        head_office_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=head_office,
            account_name='HO Bank',
        )
        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='Trading Bank',
        )
        self.request.status = 'APPROVED'
        self.request.save(update_fields=['status'])
        user = get_user_model().objects.create_user(
            username='salary-fund-operator',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()
        request = APIRequestFactory().post(
            f'/api/accounts/requests/{self.request.id}/resolve/?company_id={self.company.id}',
            {
                'action': 'PAY_AND_POST',
                'payment_mode': 'FUND_UNIT_BANK',
                'bank_account_id': head_office_bank.id,
                'target_unit_bank_id': unit_bank.id,
            },
            format='json',
        )
        force_authenticate(request, user=user)

        response = DepartmentRequestResolveAPIView.as_view()(request, pk=self.request.id)

        self.assertEqual(response.status_code, 200)
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'APPROVED')
        self.assertEqual(
            GLEntry.objects.filter(
                company=self.company,
                voucher_no=self.request.request_no,
                voucher_type='Unit Bank Funding',
                is_cancelled=False,
            ).count(),
            4,
        )
        self.assertFalse(GLEntry.objects.filter(
            company=self.company,
            voucher_no=self.request.request_no,
            voucher_type__in=('Salary Sheet', 'Salary Payout'),
            is_cancelled=False,
        ).exists())

    def test_open_salary_request_can_be_edited_and_recalculates_amount(self):
        self.request.status = 'OPEN'
        self.request.save(update_fields=['status'])
        user = get_user_model().objects.create_user(
            username='salary-sheet-editor',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.is_approved = True
        user.profile.save()
        request = APIRequestFactory().put(
            f'/api/accounts/requests/{self.request.id}/?company_id={self.company.id}',
            {
                'from_unit_id': self.unit.id,
                'request_type': 'SALARY',
                'title': 'Updated Worker Salary Sheet',
                'details': 'Updated payroll details',
                'line_items': [{
                    'worker_name': 'Sudhanshu Dev',
                    'gross_amount': '100.00',
                    'pf': '5.00',
                    'amount': '95.00',
                    'payout_mode': 'BANK',
                }],
                'amount': '1.00',
                'requested_by': 'salary-sheet-editor',
            },
            format='json',
        )
        force_authenticate(request, user=user)

        response = DepartmentRequestDetailAPIView.as_view()(request, pk=self.request.id)

        self.assertEqual(response.status_code, 200)
        self.request.refresh_from_db()
        self.assertEqual(self.request.title, 'Updated Worker Salary Sheet')
        self.assertEqual(self.request.details, 'Updated payroll details')
        self.assertEqual(self.request.amount, Decimal('95.00'))
        self.assertEqual(self.request.line_items[0]['worker_name'], 'Sudhanshu Dev')

    def test_salary_request_edit_rejects_non_open_requests(self):
        user = get_user_model().objects.create_user(
            username='closed-salary-sheet-editor',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.is_approved = True
        user.profile.save()
        request = APIRequestFactory().put(
            f'/api/accounts/requests/{self.request.id}/?company_id={self.company.id}',
            {'line_items': [{'worker_name': 'Sudhanshu Dev', 'amount': '95.00'}]},
            format='json',
        )
        force_authenticate(request, user=user)

        response = DepartmentRequestDetailAPIView.as_view()(request, pk=self.request.id)

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['error'], 'Only open Salary Sheets can be edited.')

    def test_legacy_salary_reset_cancels_only_scoped_rows_and_reopens_request(self):
        self.request.status = 'CLOSED'
        self.request.approved_by_name = 'Approver'
        self.request.gl_posted = True
        self.request.save(update_fields=['status', 'approved_by_name', 'gl_posted'])
        legacy_rows = (
            ('Inter-Division Receivable', '500000.00', '0.00', 'Funding REQ-0001'),
            ('Bank - KOTAK Sales & Pur', '0.00', '500000.00', 'Transferred to KOTAK Sales & Pur for REQ-0001'),
            ('Bank - KOTAK Sales & Pur', '500000.00', '0.00', 'Funds received for REQ-0001'),
            ('Inter-Division Payable', '0.00', '500000.00', 'Payable to HO for REQ-0001'),
        )
        for account, debit, credit, remarks in legacy_rows:
            GLEntry.objects.create(
                company=self.company,
                unit=self.unit,
                posting_date='2026-11-30',
                account=account,
                voucher_type='Unit Bank Funding',
                voucher_no='REQ-0001',
                debit=debit,
                credit=credit,
                remarks=remarks,
            )
        salary_entry = GLEntry.objects.create(
            company=self.company,
            unit=self.unit,
            posting_date='2026-11-30',
            account='Salaries & Wages',
            voucher_type='Salary Sheet',
            voucher_no='REQ-0001',
            debit='100.00',
        )

        call_command(
            'reset_legacy_salary_request',
            request_no='REQ-0001',
            company_id=self.company.id,
            stdout=StringIO(),
        )

        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'OPEN')
        self.assertEqual(self.request.approved_by_name, '')
        self.assertFalse(self.request.gl_posted)
        self.assertEqual(GLEntry.objects.filter(
            company=self.company,
            voucher_no='REQ-0001',
            voucher_type='Unit Bank Funding',
            is_cancelled=True,
        ).count(), 4)
        salary_entry.refresh_from_db()
        self.assertTrue(salary_entry.is_cancelled)
