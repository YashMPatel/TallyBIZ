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

    def test_per_worker_salary_payout_keeps_partial_approved_until_all_workers_paid(self):
        self.request.status = 'APPROVED'
        self.request.amount = '125.00'
        self.request.line_items = [
            {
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
            },
            {
                'worker_name': 'Naishadh Vanand',
                'gross_amount': '60.00',
                'pf': '6.00',
                'pt': '4.00',
                'esi': '0.00',
                'advance_deduction': '0.00',
                'other_deductions': '0.00',
                'amount': '50.00',
                'payout_mode': 'CASH',
                'account_details': 'cash',
            },
        ]
        self.request.save(update_fields=['status', 'amount', 'line_items'])

        bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='Trading Bank',
            opening_balance='200.00',
        )
        GLEntry.objects.create(
            company=self.company,
            unit=self.unit,
            posting_date='2026-11-30',
            account='Unit Petty Cash',
            voucher_type='Bank Cash Withdrawal',
            voucher_no='CWD-0001',
            debit='100.00',
            credit='0.00',
        )

        user = get_user_model().objects.create_user(
            username='partial-salary-payer',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()

        req1 = APIRequestFactory().post(
            f'/api/accounts/requests/{self.request.id}/resolve/?company_id={self.company.id}',
            {'action': 'PAY_SALARY', 'bank_account_id': bank.id, 'worker_indices': [0]},
            format='json',
        )
        force_authenticate(req1, user=user)
        res1 = DepartmentRequestResolveAPIView.as_view()(req1, pk=self.request.id)

        self.assertEqual(res1.status_code, 200)
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'APPROVED')
        self.assertTrue(self.request.line_items[0]['is_paid'])
        self.assertFalse(self.request.line_items[1].get('is_paid', False))

        # Check GL API enrichment for Sudhanshu Dev (PAID + PF/PT/ESI breakdown)
        gl_req = APIRequestFactory().get(
            '/api/accounts/general-ledger/',
            {'company_id': self.company.id, 'party': 'Sudhanshu Dev'},
        )
        force_authenticate(gl_req, user=user)
        gl_res = GeneralLedgerAPIView.as_view()(gl_req)
        self.assertEqual(gl_res.status_code, 200)
        sheet_row = next(r for r in gl_res.data if r['voucher_type'] == 'Salary Sheet' and r['account'] == 'Salaries Payable')
        self.assertEqual(sheet_row['payment_status'], 'PAID')
        self.assertEqual(sheet_row['gross_amount'], 100.0)
        self.assertEqual(sheet_row['tax_amount'], 2.0)
        self.assertEqual(sheet_row['deduction_amount'], 23.0)
        self.assertIn('PF', sheet_row['deduction_details'])

        # Pay remaining worker (#1 via Cash)
        req2 = APIRequestFactory().post(
            f'/api/accounts/requests/{self.request.id}/resolve/?company_id={self.company.id}',
            {'action': 'PAY_SALARY', 'worker_indices': [1]},
            format='json',
        )
        force_authenticate(req2, user=user)
        res2 = DepartmentRequestResolveAPIView.as_view()(req2, pk=self.request.id)

        self.assertEqual(res2.status_code, 200)
        self.request.refresh_from_db()
        self.assertEqual(self.request.status, 'COMPLETED_PAID')
        self.assertTrue(self.request.line_items[1]['is_paid'])

    def test_general_ledger_enriches_sales_invoice_payment_status_and_breakdown(self):
        from selling.models import SalesInvoice, Customer
        from .models import PaymentEntry

        cust = Customer.objects.create(company=self.company, customer_name='Acme Buyer')
        inv = SalesInvoice.objects.create(
            company=self.company,
            unit=self.unit,
            customer=cust,
            invoice_number='INV-0101',
            customer_name='Acme Buyer',
            posting_date='2026-12-01',
            net_total=Decimal('1000.00'),
            tax_amount=Decimal('180.00'),
            grand_total=Decimal('1180.00'),
            status='Approved',
        )
        GLEntry.objects.create(
            company=self.company,
            unit=self.unit,
            posting_date='2026-12-01',
            account='Debtors',
            party_type='Customer',
            party='Acme Buyer',
            voucher_type='Sales Invoice',
            voucher_no='INV-0101',
            debit='1180.00',
            credit='0.00',
        )
        user = get_user_model().objects.create_user(
            username='gl-invoice-viewer',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.is_approved = True
        user.profile.save()

        req_unpaid = APIRequestFactory().get(
            '/api/accounts/general-ledger/',
            {'company_id': self.company.id, 'party': 'Acme Buyer'},
        )
        force_authenticate(req_unpaid, user=user)
        res_unpaid = GeneralLedgerAPIView.as_view()(req_unpaid)
        self.assertEqual(res_unpaid.status_code, 200)
        self.assertEqual(res_unpaid.data[0]['payment_status'], 'UNPAID')
        self.assertEqual(res_unpaid.data[0]['gross_amount'], 1000.0)
        self.assertEqual(res_unpaid.data[0]['tax_amount'], 180.0)

        PaymentEntry.objects.create(
            company=self.company,
            unit=self.unit,
            voucher_no='PAY-0101',
            posting_date='2026-12-02',
            payment_type='Receive',
            party_type='Customer',
            party_name='Acme Buyer',
            mode_of_payment='Bank',
            paid_amount=Decimal('1180.00'),
            reference_no='INV-0101',
        )
        req_paid = APIRequestFactory().get(
            '/api/accounts/general-ledger/',
            {'company_id': self.company.id, 'party': 'Acme Buyer'},
        )
        force_authenticate(req_paid, user=user)
        res_paid = GeneralLedgerAPIView.as_view()(req_paid)
        self.assertEqual(res_paid.status_code, 200)
        self.assertEqual(res_paid.data[0]['payment_status'], 'PAID')

    def test_lumpsum_fund_request_visible_to_leadership_and_records_accounts_actor(self):
        from .unit_ops_views import DepartmentRequestListCreateAPIView

        head_office = BusinessUnit.objects.get(company=self.company, unit_type='HO')
        ho_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=head_office,
            account_name='HO Main Bank',
            opening_balance='1000000.00',
        )
        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='Trading Unit Bank',
        )
        fund_req = DepartmentRequest.objects.create(
            company=self.company,
            from_unit=self.unit,
            to_unit=head_office,
            request_no='REQ-0099',
            posting_date='2026-12-12',
            request_type='PETTY_TOPUP',
            title='Lumpsum Unit Fund Request — 1 Month',
            amount=Decimal('500000.00'),
            status='OPEN',
            requested_by='Trading Staff',
        )

        # GM assigned to a unit should still see company-wide fund notifications via scope=notifications
        gm_user = get_user_model().objects.create_user(
            username='gm-viewer',
            first_name='Ramesh',
            last_name='Patel',
            password='test-password',
        )
        gm_user.profile.company = self.company
        gm_user.profile.role = 'GM'
        gm_user.profile.assigned_unit = head_office
        gm_user.profile.is_approved = True
        gm_user.profile.save()

        notif_req = APIRequestFactory().get(
            '/api/accounts/requests/',
            {'company_id': self.company.id, 'scope': 'notifications', 'unit_id': self.unit.id},
        )
        force_authenticate(notif_req, user=gm_user)
        notif_res = DepartmentRequestListCreateAPIView.as_view()(notif_req)
        self.assertEqual(notif_res.status_code, 200)
        self.assertTrue(any(r['request_no'] == 'REQ-0099' for r in notif_res.data))

        # Accounts Dept user completes transfer to Unit Bank
        acc_user = get_user_model().objects.create_user(
            username='accounts-officer',
            first_name='Kiran',
            last_name='Shah',
            password='test-password',
        )
        acc_user.profile.company = self.company
        acc_user.profile.role = 'ACCOUNTANT'
        acc_user.profile.is_approved = True
        acc_user.profile.save()

        pay_req = APIRequestFactory().post(
            f'/api/accounts/requests/{fund_req.id}/resolve/?company_id={self.company.id}',
            {
                'action': 'PAY_AND_POST',
                'payment_mode': 'FUND_UNIT_BANK',
                'bank_account_id': ho_bank.id,
                'target_unit_bank_id': unit_bank.id,
            },
            format='json',
        )
        force_authenticate(pay_req, user=acc_user)
        pay_res = DepartmentRequestResolveAPIView.as_view()(pay_req, pk=fund_req.id)

        self.assertEqual(pay_res.status_code, 200)
        fund_req.refresh_from_db()
        self.assertEqual(fund_req.status, 'COMPLETED_PAID')
        self.assertEqual(fund_req.resolved_by, 'Kiran Shah')
        self.assertTrue(GLEntry.objects.filter(
            company=self.company,
            unit=self.unit,
            account=unit_bank.ledger_name,
            voucher_type='Unit Bank Funding',
            voucher_no='REQ-0099',
            debit=Decimal('500000.00'),
            is_cancelled=False,
        ).exists())

    def test_bank_cash_withdrawal_ignores_cancelled_gl_and_uses_opening_balance_once(self):
        from .unit_ops_views import UnitPettyCashAPIView
        from .capital_banking_views import BankAccountListCreateAPIView

        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=self.unit,
            account_name='KOTAK Sales & Pur',
            opening_balance='0.00',
        )
        # Active funding of 5,00,000 + legacy cancelled credit of 5,00,000
        GLEntry.objects.create(
            company=self.company,
            unit=self.unit,
            posting_date='2026-12-12',
            account=unit_bank.ledger_name,
            voucher_type='Unit Bank Funding',
            voucher_no='REQ-0099',
            debit=Decimal('500000.00'),
            credit=Decimal('0.00'),
            is_cancelled=False,
        )
        GLEntry.objects.create(
            company=self.company,
            unit=self.unit,
            posting_date='2026-12-01',
            account=unit_bank.ledger_name,
            voucher_type='Salary Payout',
            voucher_no='REQ-0001',
            debit=Decimal('0.00'),
            credit=Decimal('500000.00'),
            is_cancelled=True,
        )

        user = get_user_model().objects.create_user(
            username='cash-withdrawer',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()

        wd_req = APIRequestFactory().post(
            f'/api/accounts/petty-cash/?company_id={self.company.id}',
            {
                'unit_id': self.unit.id,
                'txn_type': 'BANK_WITHDRAWAL',
                'bank_account_id': unit_bank.id,
                'posting_date': '2026-12-12',
                'amount': '100000.00',
                'description': 'Cash withdrawn for salary & worker advances',
            },
            format='json',
        )
        force_authenticate(wd_req, user=user)
        wd_res = UnitPettyCashAPIView.as_view()(wd_req)
        self.assertEqual(wd_res.status_code, 201)

        # Verify available_balance is 4,00,000.00 (not 0 and not double-counted)
        list_req = APIRequestFactory().get(
            f'/api/accounts/bank-accounts/?company_id={self.company.id}',
        )
        force_authenticate(list_req, user=user)
        list_res = BankAccountListCreateAPIView.as_view()(list_req)
        self.assertEqual(list_res.status_code, 200)
        kotak = next(b for b in list_res.data if b['id'] == unit_bank.id)
        self.assertEqual(kotak['available_balance'], 400000.0)

    def test_unit_expense_paid_from_unit_bank_deducts_unit_bank_directly(self):
        mfg_unit = BusinessUnit.objects.get(company=self.company, unit_type='MANUFACTURING')
        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=mfg_unit,
            account_name='ICICI Unit Division',
            opening_balance='1580000.00',
        )
        exp_req = DepartmentRequest.objects.create(
            company=self.company,
            from_unit=mfg_unit,
            request_no='REQ-0004',
            posting_date='2026-12-12',
            request_type='EXPENSE',
            title='Electricity, Gas & Utility Bills - Torrent Power Bill',
            line_items=[{'worker_name': 'Torrent Power Bill', 'payout_mode': 'BANK', 'amount': 540000}],
            amount=Decimal('540000.00'),
            status='APPROVED',
            requested_by='manis',
        )
        user = get_user_model().objects.create_user(
            username='mfg-expense-payer',
            first_name='Manish',
            last_name='Patel',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()

        pay_req = APIRequestFactory().post(
            f'/api/accounts/requests/{exp_req.id}/resolve/?company_id={self.company.id}',
            {
                'action': 'PAY_AND_POST',
                'payment_mode': 'BANK',
                'bank_account_id': unit_bank.id,
            },
            format='json',
        )
        force_authenticate(pay_req, user=user)
        pay_res = DepartmentRequestResolveAPIView.as_view()(pay_req, pk=exp_req.id)

        self.assertEqual(pay_res.status_code, 200)
        self.assertEqual(unit_bank.get_available_balance(), Decimal('1040000.00'))
        self.assertFalse(GLEntry.objects.filter(
            company=self.company,
            voucher_no='REQ-0004',
            account='Inter-Division Receivable',
            is_cancelled=False,
        ).exists())
        self.assertTrue(GLEntry.objects.filter(
            company=self.company,
            unit=mfg_unit,
            voucher_no='REQ-0004',
            account=unit_bank.ledger_name,
            credit=Decimal('540000.00'),
            is_cancelled=False,
        ).exists())

    def test_repair_unit_expense_gl_fixes_misattributed_ho_settlement(self):
        mfg_unit = BusinessUnit.objects.get(company=self.company, unit_type='MANUFACTURING')
        ho_unit = BusinessUnit.objects.get(company=self.company, unit_type='HO')
        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=mfg_unit,
            account_name='ICICI Unit Division',
            opening_balance='1580000.00',
        )
        DepartmentRequest.objects.create(
            company=self.company,
            from_unit=mfg_unit,
            to_unit=ho_unit,
            request_no='REQ-0004',
            posting_date='2026-12-12',
            request_type='EXPENSE',
            title='Electricity, Gas & Utility Bills - Torrent Power Bill',
            line_items=[{'worker_name': 'Torrent Power Bill', 'payout_mode': 'BANK', 'amount': 540000}],
            amount=Decimal('540000.00'),
            status='CLOSED',
            payment_mode='Bank (ICICI Unit Division)',
            gl_posted=True,
        )
        # Simulate prior mis-posted HO unit credit on ICICI Unit Division
        GLEntry.objects.create(company=self.company, unit=ho_unit, posting_date='2026-12-12', account='Inter-Division Receivable', party_type='Division', party=mfg_unit.name, voucher_type='Request Settlement', voucher_no='REQ-0004', debit='540000.00', credit='0.00')
        GLEntry.objects.create(company=self.company, unit=ho_unit, posting_date='2026-12-12', account=unit_bank.ledger_name, voucher_type='Request Settlement', voucher_no='REQ-0004', debit='0.00', credit='540000.00')
        GLEntry.objects.create(company=self.company, unit=mfg_unit, posting_date='2026-12-12', account='Unit Operating Expenses', party_type='Department', party=mfg_unit.name, voucher_type='Request Settlement', voucher_no='REQ-0004', debit='540000.00', credit='0.00')
        GLEntry.objects.create(company=self.company, unit=mfg_unit, posting_date='2026-12-12', account='Inter-Division Payable', party_type='Division', party=ho_unit.name, voucher_type='Request Settlement', voucher_no='REQ-0004', debit='0.00', credit='540000.00')

        self.assertEqual(unit_bank.get_available_balance(), Decimal('1580000.00'))

        call_command('repair_unit_expense_gl', request_no='REQ-0004', company_id=self.company.id, stdout=StringIO())

        self.assertEqual(unit_bank.get_available_balance(), Decimal('1040000.00'))

    def test_division_ledger_includes_unit_payment_outflows_for_ho(self):
        mfg_unit = BusinessUnit.objects.get(company=self.company, unit_type='MANUFACTURING')
        ho_unit = BusinessUnit.objects.get(company=self.company, unit_type='HO')
        unit_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=mfg_unit,
            account_name='ICICI Unit Division',
            opening_balance='0.00',
        )
        # 1. HO funds Manufacturing Unit Bank (REQ-0003)
        GLEntry.objects.create(
            company=self.company, unit=ho_unit, posting_date='2026-12-12',
            account='Inter-Division Receivable', party_type='Division', party=mfg_unit.name,
            voucher_type='Unit Bank Funding', voucher_no='REQ-0003',
            debit=Decimal('1700000.00'), credit=Decimal('0.00'),
        )
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account=unit_bank.ledger_name,
            voucher_type='Unit Bank Funding', voucher_no='REQ-0003',
            debit=Decimal('1700000.00'), credit=Decimal('0.00'),
        )
        # 2. Internal Bank -> Petty Cash withdrawal (CWD-0002) should not count as external expense
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account='Unit Petty Cash', voucher_type='Bank Cash Withdrawal', voucher_no='CWD-0002',
            debit=Decimal('120000.00'), credit=Decimal('0.00'),
        )
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account=unit_bank.ledger_name, voucher_type='Bank Cash Withdrawal', voucher_no='CWD-0002',
            debit=Decimal('0.00'), credit=Decimal('120000.00'),
        )
        # 3. Direct Unit Bank Expense payment (REQ-0004 light bill)
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account='Unit Operating Expenses', party_type='Payee', party='Torrent Power Bill',
            voucher_type='Request Settlement', voucher_no='REQ-0004',
            debit=Decimal('540000.00'), credit=Decimal('0.00'),
            remarks='Electricity, Gas & Utility Bills - Torrent Power Bill (REQ-0004)',
        )
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account=unit_bank.ledger_name,
            voucher_type='Request Settlement', voucher_no='REQ-0004',
            debit=Decimal('0.00'), credit=Decimal('540000.00'),
            remarks='Paid REQ-0004 (Bank (ICICI Unit Division)): Electricity, Gas & Utility Bills - Torrent Power Bill',
        )

        # 4. Petty cash expense (PCR-0003) from Cash Counter
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account='Daily Unit Expense', party_type='Payee', party='Courier',
            voucher_type='Counter Receipt', voucher_no='PCR-0003',
            debit=Decimal('2300.00'), credit=Decimal('0.00'),
        )
        GLEntry.objects.create(
            company=self.company, unit=mfg_unit, posting_date='2026-12-12',
            account='Unit Petty Cash',
            voucher_type='Counter Receipt', voucher_no='PCR-0003',
            debit=Decimal('0.00'), credit=Decimal('2300.00'),
        )

        user = get_user_model().objects.create_user(
            username='ho-division-viewer',
            password='test-password',
        )
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()

        gl_req = APIRequestFactory().get(
            f'/api/accounts/general-ledger/?company_id={self.company.id}&party={mfg_unit.name}'
        )
        force_authenticate(gl_req, user=user)
        gl_res = GeneralLedgerAPIView.as_view()(gl_req)

        self.assertEqual(gl_res.status_code, 200)
        vouchers = [(row['voucher_type'], row['voucher_no'], row['debit'], row['credit'], row['payment_status']) for row in gl_res.data]
        self.assertEqual(
            vouchers,
            [
                ('Unit Bank Funding', 'REQ-0003', 1700000.0, 0.0, 'POSTED'),
                ('Bank Cash Withdrawal', 'CWD-0002', 120000.0, 0.0, 'CONTRA'),
                ('Bank Cash Withdrawal', 'CWD-0002', 0.0, 120000.0, 'CONTRA'),
                ('Request Settlement', 'REQ-0004', 0.0, 540000.0, 'PAID'),
                ('Counter Receipt', 'PCR-0003', 0.0, 2300.0, 'PAID'),
            ],
        )
        net_bal = sum(row['debit'] - row['credit'] for row in gl_res.data)
        self.assertEqual(net_bal, 1157700.0)

    def test_payment_entry_routes_to_unit_bank_and_shows_in_division_ledger(self):
        from .models import PaymentEntry
        from .serializers import PaymentEntrySerializer

        trading_unit = self.unit
        kotak_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=trading_unit,
            account_name='KOTAK Sales & Pur',
            purpose='SALES_PURCHASE',
            opening_balance='0.00',
        )
        # Simulate a legacy PaymentEntry previously posted to generic "Bank Account"
        pay = PaymentEntry.objects.create(
            company=self.company,
            unit=trading_unit,
            voucher_no='PAY-0573',
            posting_date='2026-12-08',
            payment_type='Receive',
            party_type='Customer',
            party_name='Test Customer',
            mode_of_payment='Bank',
            paid_amount=Decimal('472000.00'),
            reference_no='CHQ-8754',
        )
        GLEntry.objects.create(
            company=self.company, unit=trading_unit, posting_date='2026-12-08',
            account='Bank Account', voucher_type='Payment Entry', voucher_no='PAY-0573',
            debit=Decimal('472000.00'), credit=Decimal('0.00'),
        )
        GLEntry.objects.create(
            company=self.company, unit=trading_unit, posting_date='2026-12-08',
            account='Debtors', party_type='Customer', party='Test Customer',
            voucher_type='Payment Entry', voucher_no='PAY-0573',
            debit=Decimal('0.00'), credit=Decimal('472000.00'),
        )

        call_command('repair_payment_bank_gl', company_id=self.company.id, voucher_no='PAY-0573', stdout=StringIO())

        pay.refresh_from_db()
        self.assertEqual(pay.bank_account_id, kotak_bank.id)
        self.assertEqual(kotak_bank.get_available_balance(), Decimal('472000.00'))
        self.assertFalse(GLEntry.objects.filter(
            company=self.company, voucher_no='PAY-0573', account='Bank Account', is_cancelled=False,
        ).exists())

        # Also test serializer auto-links new Bank payments to unit bank
        ser = PaymentEntrySerializer(data={
            'company': self.company.id,
            'unit': trading_unit.id,
            'voucher_no': 'PAY-0574',
            'posting_date': '2026-12-12',
            'payment_type': 'Receive',
            'party_type': 'Customer',
            'party_name': 'Test Customer',
            'mode_of_payment': 'Bank',
            'paid_amount': '10000.00',
        })
        self.assertTrue(ser.is_valid(), ser.errors)
        ser.save()
        self.assertEqual(kotak_bank.get_available_balance(), Decimal('482000.00'))

        user = get_user_model().objects.create_user(username='trading-div-viewer', password='pw')
        user.profile.company = self.company
        user.profile.role = 'ADMIN'
        user.profile.is_approved = True
        user.profile.save()
        gl_req = APIRequestFactory().get(
            f'/api/accounts/general-ledger/?company_id={self.company.id}&party={trading_unit.name}'
        )
        force_authenticate(gl_req, user=user)
        gl_res = GeneralLedgerAPIView.as_view()(gl_req)
        self.assertEqual(gl_res.status_code, 200)
        vouchers = [(row['voucher_no'], row['account'], row['debit']) for row in gl_res.data]
        self.assertIn(('PAY-0573', kotak_bank.ledger_name, 472000.0), vouchers)
        self.assertIn(('PAY-0574', kotak_bank.ledger_name, 10000.0), vouchers)

    def test_head_office_petty_cash_bank_withdrawal_salary_and_ledger(self):
        from accounts.unit_ops_views import (
            DepartmentRequestListCreateAPIView,
            DepartmentRequestResolveAPIView,
            UnitPettyCashAPIView,
        )

        ho_unit = BusinessUnit.objects.filter(company=self.company, unit_type='HO').first()
        self.assertIsNotNone(ho_unit)
        ho_bank = CompanyBankAccount.objects.create(
            company=self.company,
            unit=None,
            account_name='HDFC- Capital & Loan Account',
            purpose='CAPITAL_LOAN',
            opening_balance='500000.00',
        )
        admin_user = get_user_model().objects.create_user(username='ho-admin', password='pw')
        admin_user.profile.company = self.company
        admin_user.profile.role = 'ADMIN'
        admin_user.profile.is_approved = True
        admin_user.profile.save()

        factory = APIRequestFactory()

        # 1. HO Bank Cash Withdrawal (+) into Head Office Cash Counter
        wd_req = factory.post(
            f'/api/accounts/petty-cash/?company_id={self.company.id}',
            {
                'unit_id': ho_unit.id,
                'txn_type': 'BANK_WITHDRAWAL',
                'bank_account_id': ho_bank.id,
                'posting_date': '2026-12-13',
                'amount': '50000.00',
                'description': 'HO Counter Cash Withdrawal',
            },
            format='json',
        )
        force_authenticate(wd_req, user=admin_user)
        wd_res = UnitPettyCashAPIView.as_view()(wd_req)
        self.assertEqual(wd_res.status_code, 201, wd_res.data)

        # 2. HO Counter Receipt (-) expense from Head Office Cash Counter
        ce_req = factory.post(
            f'/api/accounts/petty-cash/?company_id={self.company.id}',
            {
                'unit_id': ho_unit.id,
                'txn_type': 'COUNTER_EXPENSE',
                'posting_date': '2026-12-13',
                'party_or_payee': 'Office Courier',
                'expense_head': 'Courier & Office Misc',
                'amount': '2500.00',
                'description': 'HO Counter Courier',
            },
            format='json',
        )
        force_authenticate(ce_req, user=admin_user)
        ce_res = UnitPettyCashAPIView.as_view()(ce_req)
        self.assertEqual(ce_res.status_code, 201, ce_res.data)

        # 3. HO Salary Sheet (1 Cash + 1 Bank) -> Approve -> Pay
        sal_req = factory.post(
            f'/api/accounts/requests/?company_id={self.company.id}',
            {
                'from_unit_id': ho_unit.id,
                'request_type': 'SALARY',
                'title': 'Dec 2026 HO Staff Salary',
                'line_items': [
                    {'worker_name': 'Ramesh Clerk', 'gross_amount': 20000, 'amount': 20000, 'payout_mode': 'BANK'},
                    {'worker_name': 'Suresh Peon', 'gross_amount': 12000, 'amount': 12000, 'payout_mode': 'CASH'},
                ],
                'amount': 32000,
            },
            format='json',
        )
        force_authenticate(sal_req, user=admin_user)
        sal_res = DepartmentRequestListCreateAPIView.as_view()(sal_req)
        self.assertEqual(sal_res.status_code, 201, sal_res.data)
        req_id = sal_res.data['id']

        app_req = factory.post(
            f'/api/accounts/requests/{req_id}/resolve/?company_id={self.company.id}',
            {'action': 'APPROVE'},
            format='json',
        )
        force_authenticate(app_req, user=admin_user)
        self.assertEqual(DepartmentRequestResolveAPIView.as_view()(app_req, pk=req_id).status_code, 200)

        pay_req = factory.post(
            f'/api/accounts/requests/{req_id}/resolve/?company_id={self.company.id}',
            {'action': 'PAY_SALARY', 'bank_account_id': ho_bank.id},
            format='json',
        )
        force_authenticate(pay_req, user=admin_user)
        pay_res = DepartmentRequestResolveAPIView.as_view()(pay_req, pk=req_id)
        self.assertEqual(pay_res.status_code, 200, pay_res.data)

        # Verify HO balances & GL statement
        pc_req = factory.get(f'/api/accounts/petty-cash/?company_id={self.company.id}&unit_id={ho_unit.id}')
        force_authenticate(pc_req, user=admin_user)
        pc_res = UnitPettyCashAPIView.as_view()(pc_req)
        self.assertEqual(pc_res.status_code, 200)
        ho_bal = next(b for b in pc_res.data['unit_balances'] if b['unit_id'] == ho_unit.id)
        self.assertEqual(ho_bal['available_cash_balance'], 35500.0)
        self.assertEqual(ho_bank.get_available_balance(), Decimal('430000.00'))

        gl_req = factory.get(
            f'/api/accounts/general-ledger/?company_id={self.company.id}&party={ho_unit.name}'
        )
        force_authenticate(gl_req, user=admin_user)
        gl_res = GeneralLedgerAPIView.as_view()(gl_req)
        self.assertEqual(gl_res.status_code, 200)
        gl_vtypes = {row['voucher_type'] for row in gl_res.data}
        self.assertIn('Bank Cash Withdrawal', gl_vtypes)
        self.assertIn('Counter Receipt', gl_vtypes)
        self.assertIn('Salary Payout', gl_vtypes)
        self.assertFalse(
            GLEntry.objects.filter(
                company=self.company, unit=ho_unit, account__startswith='Inter-Division', party=ho_unit.name,
            ).exists()
        )
