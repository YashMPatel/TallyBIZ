from decimal import Decimal
from django.db import transaction
from django.db.models import Sum, Q
from django.utils import timezone
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status

from .models import (
    Company, BusinessUnit, ensure_default_units,
    GLEntry, PaymentEntry, UnitPettyCashTransaction, DepartmentRequest,
    CompanyBankAccount, UserProfile, ApprovalLimitSetting, DocumentQueryFlag
)
from .views import get_active_company, resolve_active_unit



def _resolve_required_approver(company, amount):
    limits, _ = ApprovalLimitSetting.objects.get_or_create(company=company)
    amt = Decimal(str(amount or 0))
    ladder = [
        ('MANAGER', Decimal(str(limits.manager_limit or 0))),
        ('GM', Decimal(str(limits.gm_limit or 0))),
        ('CEO', Decimal(str(limits.ceo_limit or 0))),
        ('CA', Decimal(str(limits.ca_limit or 0))),
    ]
    for role_code, lim in ladder:
        if lim > 0 and amt <= lim:
            return role_code
    return 'ADMIN'


def _can_see_approver_identity(viewer_role, approver_role, is_originating_dept=False):
    vr = str(viewer_role or '').strip().upper().replace(' ', '_')
    ar = str(approver_role or '').strip().upper().replace(' ', '_')
    if vr in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTS_&_TREASURY'):
        return True
    if is_originating_dept:
        return True
    hierarchy = {'MANAGER': 1, 'GM': 2, 'CEO': 3, 'CA': 4, 'ADMIN': 5, 'OWNER': 5}
    v_lvl = hierarchy.get(vr, 0)
    a_lvl = hierarchy.get(ar, 1)
    return v_lvl >= a_lvl and v_lvl > 0


def _salary_treasury_split(request_obj, transfer_amount):
    line_items = request_obj.line_items or []
    salary_total = sum(
        (Decimal(str(item.get('amount') or item.get('net_amount') or item.get('net_salary') or 0)) for item in line_items),
        Decimal('0.00'),
    ).quantize(Decimal('0.01'))
    if salary_total <= 0:
        salary_total = Decimal(str(request_obj.amount or 0)).quantize(Decimal('0.01'))

    cash_part = sum(
        (
            Decimal(str(item.get('amount') or item.get('net_amount') or item.get('net_salary') or 0))
            for item in line_items
            if str(item.get('payout_mode') or item.get('payment_mode') or item.get('mode') or '').strip().upper() == 'CASH'
        ),
        Decimal('0.00'),
    ).quantize(Decimal('0.01'))
    worker_bank = (salary_total - cash_part).quantize(Decimal('0.01'))
    if worker_bank < 0:
        worker_bank = Decimal('0.00')
    transfer = Decimal(str(transfer_amount or 0)).quantize(Decimal('0.01'))
    surplus = max(Decimal('0.00'), (transfer - salary_total).quantize(Decimal('0.01')))
    return {
        'worker_bank_payout': worker_bank,
        'unit_cash_withdrawal': cash_part,
        'surplus_unit_bank_balance': surplus,
        'salary_total': salary_total,
    }


@transaction.atomic
def sync_salary_request_gl(request_obj, include_payout=False, payout_bank_account=None, worker_indices=None):
    if request_obj.request_type != 'SALARY' or request_obj.status == 'REJECTED':
        return 0

    company = request_obj.company
    unit = request_obj.from_unit
    line_items = request_obj.line_items or []
    if not line_items or not include_payout:
        return 0

    GLEntry.objects.filter(
        company=company,
        voucher_no=request_obj.request_no,
        voucher_type='Request Settlement',
        is_cancelled=False,
    ).update(is_cancelled=True)

    selected_set = set(int(i) for i in worker_indices) if worker_indices is not None else None
    existing_accrual_parties = {
        str(p or '').strip().lower()
        for p in GLEntry.objects.filter(
            company=company,
            voucher_no=request_obj.request_no,
            voucher_type='Salary Sheet',
            is_cancelled=False,
        ).values_list('party', flat=True)
        if str(p or '').strip()
    }
    existing_payout_parties = {
        str(p or '').strip().lower()
        for p in GLEntry.objects.filter(
            company=company,
            voucher_no=request_obj.request_no,
            voucher_type='Salary Payout',
            is_cancelled=False,
        ).values_list('party', flat=True)
        if str(p or '').strip()
    }

    posting_date = request_obj.posting_date or timezone.now().date()
    unit_bank_q = Q(unit=unit) | Q(unit__isnull=True) if (unit and unit.unit_type == 'HO') else Q(unit=unit)
    bank_account = payout_bank_account or CompanyBankAccount.objects.filter(
        company=company, is_active=True
    ).filter(unit_bank_q).first()
    bank_ledger = bank_account.ledger_name if bank_account else 'Bank Account'
    rows = []

    def add_entry(account, party, debit, credit, remarks, against, party_type='Employee', voucher_type='Salary Sheet'):
        amount_debit = Decimal(str(debit or 0)).quantize(Decimal('0.01'))
        amount_credit = Decimal(str(credit or 0)).quantize(Decimal('0.01'))
        if amount_debit == 0 and amount_credit == 0:
            return
        rows.append(GLEntry(
            company=company,
            unit=unit,
            posting_date=posting_date,
            account=account,
            party_type=party_type,
            party=party,
            voucher_type=voucher_type,
            voucher_no=request_obj.request_no,
            against=against,
            debit=amount_debit,
            credit=amount_credit,
            remarks=remarks,
        ))

    total_debit = Decimal('0.00')
    total_credit = Decimal('0.00')
    payout_items = []
    for idx, item in enumerate(line_items):
        if selected_set is not None and idx not in selected_set:
            continue
        worker_name = str(
            item.get('worker_name') or item.get('employee_name') or
            item.get('payee_name') or item.get('item_name') or item.get('name') or ''
        ).strip()
        if not worker_name:
            continue
        worker_key = worker_name.lower()

        pf = Decimal(str(item.get('pf') or item.get('pf_deduction') or 0)).quantize(Decimal('0.01'))
        pt = Decimal(str(item.get('pt') or item.get('pt_deduction') or 0)).quantize(Decimal('0.01'))
        esi = Decimal(str(item.get('esi') or item.get('esi_deduction') or 0)).quantize(Decimal('0.01'))
        advance = Decimal(str(item.get('advance_deduction') or 0)).quantize(Decimal('0.01'))
        other = Decimal(str(item.get('other_deductions') or 0)).quantize(Decimal('0.01'))
        net = Decimal(str(item.get('amount') or item.get('net_amount') or item.get('net_salary') or 0)).quantize(Decimal('0.01'))
        deductions = pf + pt + esi + advance + other
        gross = Decimal(str(item.get('gross_amount') or item.get('gross_salary') or 0)).quantize(Decimal('0.01'))
        if gross <= 0:
            gross = net + deductions
        if gross < net + deductions:
            raise ValueError(f'Salary deductions exceed gross salary for {worker_name} in {request_obj.request_no}.')
        residual = gross - net - deductions
        other += residual

        payout_mode = str(item.get('payout_mode') or item.get('payment_mode') or 'BANK').strip().upper()
        payout_mode = payout_mode if payout_mode in ('BANK', 'UPI', 'CASH') else 'BANK'
        account_details = str(item.get('account_details') or '').strip()
        payout_label = str(item.get('payout_label') or payout_mode).strip()
        payout_description = payout_label
        if account_details and account_details.casefold() not in payout_label.casefold():
            payout_description = f"{payout_label} ({account_details})"
        detail = (
            f"{request_obj.title} • Gross {gross:.2f}; PF {pf:.2f}; PT {pt:.2f}; "
            f"ESI {esi:.2f}; Advance {advance:.2f}; Other deductions {other:.2f}; "
            f"Net {net:.2f}; Payout {payout_description}"
        )
        salary_summary = (
            f"{request_obj.title} • Net {company.currency_symbol}{net:,.2f} • {payout_description}"
        )

        if worker_key not in existing_accrual_parties:
            add_entry('Salaries & Wages', worker_name, gross, 0, detail, 'Salary Payable')
            add_entry('Salaries Payable', worker_name, 0, net, salary_summary, 'Salaries & Wages')
            add_entry('PF Payable', worker_name, 0, pf, detail, 'Salaries & Wages')
            add_entry('PT Payable', worker_name, 0, pt, detail, 'Salaries & Wages')
            add_entry('ESI Payable', worker_name, 0, esi, detail, 'Salaries & Wages')
            add_entry('Worker Advances', worker_name, 0, advance, detail, 'Salaries & Wages')
            add_entry('Other Payroll Deductions Payable', worker_name, 0, other, detail, 'Salaries & Wages')
            total_debit += gross
            total_credit += net + pf + pt + esi + advance + other
            existing_accrual_parties.add(worker_key)

        if include_payout and worker_key not in existing_payout_parties:
            payout_items.append((worker_name, net, payout_mode, account_details, payout_label))
            existing_payout_parties.add(worker_key)

    if total_debit != total_credit:
        raise ValueError(f'Salary Sheet {request_obj.request_no} does not balance: debit {total_debit}, credit {total_credit}.')

    if include_payout and payout_items:
        payout_date = timezone.now().date()
        for worker_name, net, payout_mode, account_details, payout_label in payout_items:
            if net <= 0:
                continue
            payout_ledger = 'Unit Petty Cash' if payout_mode == 'CASH' else bank_ledger
            payout_description = payout_label
            if account_details and account_details.casefold() not in payout_label.casefold():
                payout_description = f"{payout_label} ({account_details})"
            remarks = (
                f"{request_obj.title} • Net {company.currency_symbol}{net:,.2f} • "
                f"{payout_description}"
            )
            for account, debit, credit in (
                ('Salaries Payable', net, 0),
                (payout_ledger, 0, net),
            ):
                rows.append(GLEntry(
                    company=company,
                    unit=unit,
                    posting_date=payout_date,
                    account=account,
                    party_type='Employee',
                    party=worker_name,
                    voucher_type='Salary Payout',
                    voucher_no=request_obj.request_no,
                    against=worker_name if account == payout_ledger else payout_ledger,
                    debit=Decimal(str(debit)).quantize(Decimal('0.01')),
                    credit=Decimal(str(credit)).quantize(Decimal('0.01')),
                    remarks=remarks,
                ))

    if not rows:
        return 0
    GLEntry.objects.bulk_create(rows)
    return len(rows)


class UnitPettyCashAPIView(APIView):

    def get(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'transactions': [], 'unit_balances': [], 'total_balance': 0})
        ensure_default_units(comp)
        u = resolve_active_unit(request, comp)

        qs = UnitPettyCashTransaction.objects.filter(company=comp).select_related('unit')
        if u and u.unit_type != 'HO':
            qs = qs.filter(unit=u)

        debit_types = ('COUNTER_EXPENSE', 'CASH_DEPOSIT')
        credit_types = ('BANK_WITHDRAWAL', 'HO_ALLOCATION', 'SCRAP_INCOME')

        txns = [
            {
                'id': t.id,
                'voucher_no': t.voucher_no,
                'posting_date': str(t.posting_date),
                'unit_id': t.unit_id,
                'unit_name': t.unit.name if t.unit else '',
                'unit_type': t.unit.unit_type if t.unit else '',
                'txn_type': t.txn_type,
                'party_or_payee': t.party_or_payee,
                'expense_head': t.expense_head,
                'amount': float(t.amount),
                'signed_amount': float(-t.amount if t.txn_type in debit_types else t.amount),
                'description': t.description,
                'created_by': t.created_by,
                'sent_to_ho': t.sent_to_ho,
            }
            for t in qs.order_by('-posting_date', '-id')[:300]
        ]

        unit_balances = []
        total_bal = Decimal('0.00')
        for bu in BusinessUnit.objects.filter(company=comp, is_active=True).order_by('id'):
            u_txns = UnitPettyCashTransaction.objects.filter(company=comp, unit=bu)
            bank_wd = u_txns.filter(txn_type='BANK_WITHDRAWAL').aggregate(s=Sum('amount'))['s'] or Decimal('0.00')
            ho_alloc = u_txns.filter(txn_type='HO_ALLOCATION').aggregate(s=Sum('amount'))['s'] or Decimal('0.00')
            scrap_in = u_txns.filter(txn_type='SCRAP_INCOME').aggregate(s=Sum('amount'))['s'] or Decimal('0.00')
            exp_spent = u_txns.filter(txn_type='COUNTER_EXPENSE').aggregate(s=Sum('amount'))['s'] or Decimal('0.00')
            cash_dep = u_txns.filter(txn_type='CASH_DEPOSIT').aggregate(s=Sum('amount'))['s'] or Decimal('0.00')

            credits = bank_wd + ho_alloc + scrap_in
            debits = exp_spent + cash_dep
            bal = credits - debits
            cash_gl = GLEntry.objects.filter(
                company=comp,
                unit=bu,
                account='Unit Petty Cash',
                is_cancelled=False,
            ).aggregate(dr=Sum('debit'), cr=Sum('credit'))
            available_cash = (
                (cash_gl['dr'] or Decimal('0.00')) -
                (cash_gl['cr'] or Decimal('0.00'))
            ).quantize(Decimal('0.01'))
            total_bal += bal
            unit_balances.append({
                'unit_id': bu.id,
                'code': bu.code,
                'name': bu.name,
                'unit_type': bu.unit_type,
                'bank_withdrawn': float(bank_wd),
                'ho_allocated': float(ho_alloc),
                'scrap_income': float(scrap_in),
                'expense_settled': float(exp_spent),
                'cash_deposited': float(cash_dep),
                'total_credited': float(credits),
                'total_spent': float(debits),
                'credit_balance': float(bal),
                'available_cash_balance': float(available_cash),
                'status_flag': 'PLUS' if bal > 0 else ('MINUS' if bal < 0 else 'ZERO'),
            })

        return Response({
            'transactions': txns,
            'unit_balances': unit_balances,
            'total_balance': float(total_bal),
        })

    @transaction.atomic
    def post(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        ensure_default_units(comp)

        data = request.data
        txn_type = (data.get('txn_type') or 'COUNTER_EXPENSE').strip()
        amt = Decimal(str(data.get('amount') or 0)).quantize(Decimal('0.01'))
        if amt <= 0:
            return Response({'error': 'Amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)

        target_unit_id = data.get('unit_id')
        unit_obj = BusinessUnit.objects.filter(company=comp, id=target_unit_id).first() if target_unit_id else resolve_active_unit(request, comp, default_unit_type='MANUFACTURING')
        if not unit_obj:
            unit_obj = BusinessUnit.objects.filter(company=comp, is_active=True).first()

        ho_unit = BusinessUnit.objects.filter(company=comp, unit_type='HO').first() or unit_obj
        bank_id = data.get('bank_account_id')
        bank_obj = CompanyBankAccount.objects.filter(company=comp, id=bank_id, is_active=True).first() if bank_id else None
        if txn_type == 'HO_ALLOCATION' and ho_unit and unit_obj.id == ho_unit.id:
            return Response(
                {'error': "Use 'Bank Cash Withdrawal (+)' to add cash from a Head Office bank into the Head Office Cash Counter."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if txn_type in ('BANK_WITHDRAWAL', 'CASH_DEPOSIT'):
            if unit_obj.unit_type != 'HO':
                if bank_obj and bank_obj.unit_id != unit_obj.id:
                    return Response(
                        {'error': f"Access denied: {bank_obj.account_name} is not allocated to {unit_obj.name}."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                if not bank_obj:
                    bank_obj = CompanyBankAccount.objects.filter(company=comp, unit=unit_obj, is_active=True).first()
                if not bank_obj:
                    return Response(
                        {'error': f"No bank account is allocated to {unit_obj.name}. Ask Head Office to assign a bank account first."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                if bank_obj and bank_obj.unit_id not in (unit_obj.id, None):
                    return Response(
                        {'error': f"Access denied: {bank_obj.account_name} is allocated to {bank_obj.unit.name if bank_obj.unit else 'another unit'}, not Head Office."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                if not bank_obj:
                    bank_obj = CompanyBankAccount.objects.filter(
                        company=comp, is_active=True
                    ).filter(Q(unit=unit_obj) | Q(unit__isnull=True)).first()
        elif not bank_obj and txn_type == 'HO_ALLOCATION':
            bank_obj = (
                CompanyBankAccount.objects.filter(company=comp, is_active=True).filter(Q(unit=ho_unit) | Q(unit__isnull=True)).first()
                or CompanyBankAccount.objects.filter(company=comp, is_active=True).first()
            )
        bank_ledger = bank_obj.ledger_name if bank_obj else 'Bank Account'
        if txn_type == 'COUNTER_EXPENSE':
            from django.db.models import Sum
            u_txns = UnitPettyCashTransaction.objects.filter(company=comp, unit=unit_obj)
            credits = (
                (u_txns.filter(txn_type='BANK_WITHDRAWAL').aggregate(s=Sum('amount'))['s'] or Decimal('0.00'))
                + (u_txns.filter(txn_type='HO_ALLOCATION').aggregate(s=Sum('amount'))['s'] or Decimal('0.00'))
                + (u_txns.filter(txn_type='SCRAP_INCOME').aggregate(s=Sum('amount'))['s'] or Decimal('0.00'))
            )
            debits = (
                (u_txns.filter(txn_type='COUNTER_EXPENSE').aggregate(s=Sum('amount'))['s'] or Decimal('0.00'))
                + (u_txns.filter(txn_type='CASH_DEPOSIT').aggregate(s=Sum('amount'))['s'] or Decimal('0.00'))
            )
            cash_on_hand = (credits - debits).quantize(Decimal('0.01'))
            if cash_on_hand < amt:
                return Response(
                    {'error': f"Insufficient Cash-on-Hand in {unit_obj.name} Counter (Available: ₹{cash_on_hand}, Required: ₹{amt}). First do 'Bank Cash Withdrawal (+)' from your Division Bank."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        if txn_type == 'BANK_WITHDRAWAL' and bank_obj:
            avail_bal = bank_obj.get_available_balance()
            if avail_bal < amt:
                return Response(
                    {'error': f"Insufficient bank balance in {bank_obj.account_name}. Available: {avail_bal:.2f}, Requested: {amt:.2f}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        bank_label = bank_obj.account_name if bank_obj else 'Bank Account'

        p_date = data.get('posting_date') or timezone.now().date()
        payee = (data.get('party_or_payee') or (bank_label if txn_type in ('BANK_WITHDRAWAL', 'CASH_DEPOSIT') else '')).strip()
        default_heads = {
            'BANK_WITHDRAWAL': 'Bank Cash Withdrawal',
            'CASH_DEPOSIT': 'Cash Deposit to Bank',
            'HO_ALLOCATION': 'Petty Cash Credit Allocation',
            'SCRAP_INCOME': 'Scrap & Waste Cash Sale',
            'COUNTER_EXPENSE': 'Daily Unit Expense',
        }
        head = (data.get('expense_head') or default_heads.get(txn_type, 'Daily Unit Expense')).strip()
        desc = (data.get('description') or '').strip()
        created_by = (data.get('created_by') or request.headers.get('X-Username') or 'Staff').strip()

        prefix_map = {
            'BANK_WITHDRAWAL': 'CWD',
            'CASH_DEPOSIT': 'CDP',
            'COUNTER_EXPENSE': 'PCR',
            'SCRAP_INCOME': 'SCR',
            'HO_ALLOCATION': 'PCA',
        }
        prefix = prefix_map.get(txn_type, 'PCR')
        cnt = UnitPettyCashTransaction.objects.filter(company=comp, voucher_no__startswith=prefix).count() + 1
        vno = f"{prefix}-{cnt:04d}"

        txn = UnitPettyCashTransaction.objects.create(
            company=comp,
            unit=unit_obj,
            voucher_no=vno,
            posting_date=p_date,
            txn_type=txn_type,
            party_or_payee=payee,
            expense_head=head,
            amount=amt,
            description=desc,
            created_by=created_by,
            sent_to_ho=True,
        )

        # Double-Entry GL Posting (Strictly Division-Attributed)
        if txn_type == 'BANK_WITHDRAWAL':
            bank_unit = (bank_obj.unit if bank_obj and bank_obj.unit else ho_unit) or unit_obj
            if bank_unit.id != unit_obj.id:
                GLEntry.objects.create(
                    company=comp, unit=bank_unit, posting_date=p_date,
                    account='Inter-Division Receivable', party_type='Division', party=unit_obj.name,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against=bank_ledger, debit=amt, credit=Decimal('0.00'),
                    remarks=f"Cash withdrawn from {bank_label} for {unit_obj.name}: {desc}"
                )
                GLEntry.objects.create(
                    company=comp, unit=bank_unit, posting_date=p_date,
                    account=bank_ledger, party_type=None, party=None,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against=unit_obj.name, debit=Decimal('0.00'), credit=amt,
                    remarks=f"Cash withdrawal #{vno} ({bank_label})"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Unit Petty Cash', party_type=None, party=None,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against=bank_label, debit=amt, credit=Decimal('0.00'),
                    remarks=f"Petty Cash (+) withdrawn via {bank_label}: {desc}"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Inter-Division Payable', party_type='Division', party=bank_unit.name,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt,
                    remarks=f"Inter-division settlement for cash withdrawal #{vno}"
                )
            else:
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Unit Petty Cash', party_type=None, party=None,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against=bank_ledger, debit=amt, credit=Decimal('0.00'),
                    remarks=f"Cash withdrawn from {bank_label} to {unit_obj.name} Petty Cash: {desc}"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account=bank_ledger, party_type=None, party=None,
                    voucher_type='Bank Cash Withdrawal', voucher_no=vno,
                    against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt,
                    remarks=f"Cash withdrawal #{vno} by {unit_obj.name}: {desc}"
                )
        elif txn_type == 'CASH_DEPOSIT':
            bank_unit = (bank_obj.unit if bank_obj and bank_obj.unit else ho_unit) or unit_obj
            if bank_unit.id != unit_obj.id:
                GLEntry.objects.create(
                    company=comp, unit=bank_unit, posting_date=p_date,
                    account=bank_ledger, party_type=None, party=None,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against=unit_obj.name, debit=amt, credit=Decimal('0.00'),
                    remarks=f"Cash deposited from {unit_obj.name}: {desc}"
                )
                GLEntry.objects.create(
                    company=comp, unit=bank_unit, posting_date=p_date,
                    account='Inter-Division Payable', party_type='Division', party=unit_obj.name,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against=bank_ledger, debit=Decimal('0.00'), credit=amt,
                    remarks=f"Cash deposit credit for {unit_obj.name} (#{vno})"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Inter-Division Receivable', party_type='Division', party=bank_unit.name,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against='Unit Petty Cash', debit=amt, credit=Decimal('0.00'),
                    remarks=f"Cash deposited to {bank_label} (#{vno})"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Unit Petty Cash', party_type=None, party=None,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against=bank_label, debit=Decimal('0.00'), credit=amt,
                    remarks=f"Petty Cash (-) deposited to {bank_label}: {desc}"
                )
            else:
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account=bank_ledger, party_type=None, party=None,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against='Unit Petty Cash', debit=amt, credit=Decimal('0.00'),
                    remarks=f"Cash deposited to {bank_label} from {unit_obj.name}: {desc}"
                )
                GLEntry.objects.create(
                    company=comp, unit=unit_obj, posting_date=p_date,
                    account='Unit Petty Cash', party_type=None, party=None,
                    voucher_type='Cash Deposit to Bank', voucher_no=vno,
                    against=bank_ledger, debit=Decimal('0.00'), credit=amt,
                    remarks=f"Petty Cash (-) deposited to bank #{vno}: {desc}"
                )
        elif txn_type == 'HO_ALLOCATION':
            GLEntry.objects.create(
                company=comp, unit=ho_unit, posting_date=p_date,
                account='Inter-Division Receivable', party_type='Division', party=unit_obj.name,
                voucher_type='Petty Cash Allocation', voucher_no=vno,
                against=bank_ledger, debit=amt, credit=Decimal('0.00'),
                remarks=f"Petty Cash Credit allocated to {unit_obj.name}: {desc}"
            )
            GLEntry.objects.create(
                company=comp, unit=ho_unit, posting_date=p_date,
                account=bank_ledger, party_type=None, party=None,
                voucher_type='Petty Cash Allocation', voucher_no=vno,
                against=unit_obj.name, debit=Decimal('0.00'), credit=amt,
                remarks=f"Petty Cash transferred to {unit_obj.name}"
            )
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account='Unit Petty Cash', party_type=None, party=None,
                voucher_type='Petty Cash Allocation', voucher_no=vno,
                against='Head Office', debit=amt, credit=Decimal('0.00'),
                remarks="Petty Cash Credit (+) received from Head Office"
            )
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account='Inter-Division Payable', party_type='Division', party=ho_unit.name,
                voucher_type='Petty Cash Allocation', voucher_no=vno,
                against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt,
                remarks="Petty Cash Credit liability to Head Office"
            )
        elif txn_type == 'COUNTER_EXPENSE':
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account=head or 'Unit Petty Expenses', party_type='Payee', party=payee or 'Counter Receipt',
                voucher_type='Counter Receipt', voucher_no=vno,
                against='Unit Petty Cash', debit=amt, credit=Decimal('0.00'),
                remarks=f"Counter Receipt #{vno} ({unit_obj.name}): {desc}"
            )
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account='Unit Petty Cash', party_type=None, party=None,
                voucher_type='Counter Receipt', voucher_no=vno,
                against=head or 'Unit Petty Expenses', debit=Decimal('0.00'), credit=amt,
                remarks=f"Petty Cash Credit (-) spent via Counter Receipt #{vno}"
            )
        elif txn_type == 'SCRAP_INCOME':
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account='Unit Petty Cash', party_type=None, party=None,
                voucher_type='Cash Received Voucher', voucher_no=vno,
                against='Scrap & Waste Income', debit=amt, credit=Decimal('0.00'),
                remarks=f"Scrap/Waste Cash Received #{vno} ({unit_obj.name}): {desc}"
            )
            GLEntry.objects.create(
                company=comp, unit=unit_obj, posting_date=p_date,
                account='Scrap & Waste Income', party_type='Buyer', party=payee or 'Scrap Cash Sale',
                voucher_type='Cash Received Voucher', voucher_no=vno,
                against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt,
                remarks=f"Cash Received Voucher #{vno}: {desc}"
            )

        return Response({'id': txn.id, 'voucher_no': txn.voucher_no, 'message': 'Voucher recorded.'}, status=status.HTTP_201_CREATED)


class UnitWorkerDirectoryAPIView(APIView):
    """Returns unit-specific worker profiles + net pending advance balance."""

    def get(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'workers': []})

        unit_id = request.query_params.get('unit_id')
        unit = BusinessUnit.objects.filter(company=comp, id=unit_id).first() if unit_id else resolve_active_unit(request, comp)

        workers_map = {}

        def norm_key(name):
            return ' '.join(str(name or '').strip().lower().split())

        def ensure_worker(raw_name):
            clean = ' '.join(str(raw_name or '').strip().split())
            k = norm_key(clean)
            if not k:
                return None
            if k not in workers_map:
                workers_map[k] = {
                    'worker_name': clean,
                    'salary_type': 'MONTHLY',
                    'daily_rate': 0.0,
                    'gross_amount': 0.0,
                    'payout_mode': 'BANK',
                    'account_details': '',
                    'advance_given': 0.0,
                    'advance_deducted': 0.0,
                    'pending_advance': 0.0,
                }
            return workers_map[k]

        # 1. Scan historical salary sheets for this unit (oldest -> newest so latest profile wins)
        sal_qs = DepartmentRequest.objects.filter(company=comp, request_type='SALARY').order_by('id')
        if unit:
            sal_qs = sal_qs.filter(from_unit=unit)

        for req in sal_qs:
            for li in (req.line_items or []):
                w = ensure_worker(li.get('worker_name') or li.get('item_name'))
                if not w:
                    continue
                s_type = str(li.get('salary_type') or 'MONTHLY').upper()
                w['salary_type'] = s_type if s_type in ('MONTHLY', 'DAILY', 'HOURLY') else 'MONTHLY'
                w['daily_rate'] = float(li.get('daily_rate') or 0)
                w['gross_amount'] = float(li.get('gross_amount') or li.get('amount') or 0)
                pm = str(li.get('payout_mode') or 'BANK').upper()
                w['payout_mode'] = pm if pm in ('BANK', 'UPI', 'CASH') else 'BANK'
                if li.get('account_details'):
                    w['account_details'] = str(li.get('account_details')).strip()
                if req.status != 'REJECTED':
                    w['advance_deducted'] += float(li.get('advance_deduction') or 0)

        # 2. Scan unit petty cash / counter expenses for Worker Advances
        txn_qs = UnitPettyCashTransaction.objects.filter(company=comp).order_by('id')
        if unit:
            txn_qs = txn_qs.filter(unit=unit)

        for t in txn_qs:
            head_l = str(t.expense_head or '').lower()
            desc_l = str(t.description or '').lower()
            if 'advance' in head_l or 'advance' in desc_l:
                w = ensure_worker(t.party_or_payee)
                if w and t.txn_type == 'COUNTER_EXPENSE':
                    w['advance_given'] += float(t.amount or 0)

        # 3. Also scan approved EXPENSE requests marked as Worker Advance
        exp_qs = DepartmentRequest.objects.filter(company=comp, request_type='EXPENSE', status='CLOSED').order_by('id')
        if unit:
            exp_qs = exp_qs.filter(from_unit=unit)
        for req in exp_qs:
            if 'advance' in str(req.title or '').lower() or 'advance' in str(req.details or '').lower():
                for li in (req.line_items or []):
                    payee = li.get('payee') or li.get('worker_name') or li.get('item_name')
                    w = ensure_worker(payee)
                    if w:
                        w['advance_given'] += float(li.get('amount') or req.amount or 0)

        out = []
        for w in workers_map.values():
            w['pending_advance'] = round(max(0.0, w['advance_given'] - w['advance_deducted']), 2)
            out.append(w)

        out.sort(key=lambda x: x['worker_name'].lower())
        return Response({'workers': out})


class DepartmentRequestListCreateAPIView(APIView):

    def get(self, request):
        from backend.permissions import jwt_user
        comp = get_active_company(request)
        if not comp:
            return Response([])
        u = resolve_active_unit(request, comp)
        caller = jwt_user(request)
        viewer_role = 'ADMIN'
        if caller and not caller.is_superuser:
            vp = UserProfile.objects.filter(user=caller).first()
            viewer_role = (vp.role if vp else '') or (request.headers.get('X-User-Role') or 'SALES_PURCHASE')
        elif request.headers.get('X-User-Role'):
            viewer_role = request.headers.get('X-User-Role')

        viewer_role_norm = str(viewer_role or '').strip().upper().replace(' ', '_')
        is_global_reviewer = viewer_role_norm in (
            'ADMIN', 'OWNER', 'SUPERADMIN', 'GM', 'CEO', 'CA',
            'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY',
        )

        qs = DepartmentRequest.objects.filter(company=comp).select_related('from_unit', 'to_unit')
        if u and u.unit_type != 'HO' and not (is_global_reviewer and request.GET.get('scope') == 'notifications'):
            qs = qs.filter(Q(from_unit=u) | Q(to_unit=u))

        req_list = list(qs)
        salary_req_nos = [r.request_no for r in req_list if r.request_type == 'SALARY']
        paid_parties_by_req = {}
        if salary_req_nos:
            for vno, party in GLEntry.objects.filter(
                company=comp,
                voucher_type='Salary Payout',
                voucher_no__in=salary_req_nos,
                is_cancelled=False,
            ).values_list('voucher_no', 'party'):
                p_clean = str(party or '').strip().lower()
                if p_clean:
                    paid_parties_by_req.setdefault(vno, set()).add(p_clean)

        rows = []
        for r in req_list:
            is_orig = bool(u and r.from_unit_id == u.id)
            show_app = _can_see_approver_identity(viewer_role, r.approved_by_role, is_originating_dept=is_orig)
            split = _salary_treasury_split(r, r.amount)
            raw_items = r.line_items or []
            paid_parties = paid_parties_by_req.get(r.request_no, set())
            enriched_items = []
            paid_workers_count = 0
            total_workers_count = 0
            paid_amount = Decimal('0.00')
            unpaid_amount = Decimal('0.00')
            unpaid_bank_amount = Decimal('0.00')
            unpaid_cash_amount = Decimal('0.00')

            for idx, li in enumerate(raw_items):
                if not isinstance(li, dict):
                    enriched_items.append(li)
                    continue
                item_copy = dict(li)
                if r.request_type == 'SALARY':
                    w_name = str(
                        li.get('worker_name') or li.get('employee_name') or
                        li.get('payee_name') or li.get('item_name') or li.get('name') or ''
                    ).strip()
                    amt = Decimal(str(li.get('amount') or li.get('net_amount') or li.get('net_salary') or 0)).quantize(Decimal('0.01'))
                    is_paid = bool(
                        li.get('is_paid')
                        or r.status in ('COMPLETED_PAID', 'CLOSED')
                        or (w_name and w_name.lower() in paid_parties)
                    )
                    item_copy['line_index'] = idx
                    item_copy['is_paid'] = is_paid
                    if w_name:
                        total_workers_count += 1
                        if is_paid:
                            paid_workers_count += 1
                            paid_amount += amt
                        else:
                            unpaid_amount += amt
                            p_mode = str(li.get('payout_mode') or li.get('payment_mode') or 'BANK').strip().upper()
                            if p_mode == 'CASH':
                                unpaid_cash_amount += amt
                            else:
                                unpaid_bank_amount += amt
                enriched_items.append(item_copy)

            rows.append({
                'id': r.id,
                'request_no': r.request_no,
                'posting_date': str(r.posting_date),
                'from_unit_id': r.from_unit_id,
                'from_unit_name': r.from_unit.name if r.from_unit else '',
                'to_unit_id': r.to_unit_id,
                'to_unit_name': r.to_unit.name if r.to_unit else 'Head Office',
                'request_type': r.request_type,
                'title': r.title,
                'details': r.details,
                'line_items': enriched_items,
                'amount': float(r.amount),
                'status': r.status,
                'current_approver_role': r.current_approver_role,
                'approved_by_name': r.approved_by_name if show_app else '',
                'approved_by_role': r.approved_by_role if show_app else '',
                'reconfirm_note': r.reconfirm_note,
                'payment_mode': r.payment_mode,
                'payment_ref_no': r.payment_ref_no,
                'gl_posted': r.gl_posted,
                'requested_by': r.requested_by,
                'resolved_by': r.resolved_by,
                'resolved_at': r.updated_at.strftime('%Y-%m-%d %H:%M') if r.updated_at else '',
                'resolution_note': r.resolution_note,
                'worker_bank_payout': float(split['worker_bank_payout']),
                'unit_cash_withdrawal': float(split['unit_cash_withdrawal']),
                'surplus_unit_bank_balance': float(split['surplus_unit_bank_balance']),
                'paid_workers_count': paid_workers_count,
                'total_workers_count': total_workers_count,
                'paid_amount': float(paid_amount),
                'unpaid_amount': float(unpaid_amount),
                'unpaid_bank_amount': float(unpaid_bank_amount),
                'unpaid_cash_amount': float(unpaid_cash_amount),
            })
        return Response(rows)

    @transaction.atomic
    def post(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        ensure_default_units(comp)

        data = request.data
        req_type = (data.get('request_type') or 'SALARY').strip()
        from_unit_id = data.get('from_unit_id')
        from_u = BusinessUnit.objects.filter(company=comp, id=from_unit_id).first() if from_unit_id else resolve_active_unit(request, comp, default_unit_type='MANUFACTURING')
        if not from_u:
            from_u = BusinessUnit.objects.filter(company=comp, is_active=True).first()

        if req_type == 'MATERIAL_PURCHASE':
            to_u = BusinessUnit.objects.filter(company=comp, unit_type='TRADING').first()
        elif req_type == 'PRODUCTION_ORDER':
            to_u = BusinessUnit.objects.filter(company=comp, unit_type='MANUFACTURING').first()
        else:
            to_u = BusinessUnit.objects.filter(company=comp, unit_type='HO').first()

        cnt = DepartmentRequest.objects.filter(company=comp).count() + 1
        req_no = f"REQ-{cnt:04d}"

        line_items = data.get('line_items') or []
        calc_amt = Decimal(str(data.get('amount') or 0)).quantize(Decimal('0.01'))
        if line_items and calc_amt <= 0:
            calc_amt = sum(Decimal(str(x.get('amount') or 0)) for x in line_items).quantize(Decimal('0.01'))

        p_date = data.get('posting_date') or timezone.now().date()
        req_user = (data.get('requested_by') or request.headers.get('X-Username') or 'Unit Staff').strip()
        req_approver = _resolve_required_approver(comp, calc_amt)

        obj = DepartmentRequest.objects.create(
            company=comp,
            from_unit=from_u,
            to_unit=to_u,
            request_no=req_no,
            posting_date=p_date,
            request_type=req_type,
            title=(data.get('title') or f"{req_type} Request").strip(),
            details=(data.get('details') or '').strip(),
            line_items=line_items,
            amount=calc_amt,
            status='OPEN',
            current_approver_role=req_approver,
            requested_by=req_user,
        )

        # Direct expense payout from Unit's own Bank Account when explicitly requested.
        if req_type == 'EXPENSE' and bool(data.get('pay_directly_from_unit_bank')) and calc_amt > 0:
            bank_id = data.get('bank_account_id')
            exp_unit_bank_q = Q(unit=from_u) | Q(unit__isnull=True) if from_u.unit_type == 'HO' else Q(unit=from_u)
            unit_bank = (
                CompanyBankAccount.objects.select_for_update().filter(
                    company=comp, id=bank_id, is_active=True
                ).filter(exp_unit_bank_q).first()
                if bank_id
                else CompanyBankAccount.objects.select_for_update().filter(
                    company=comp, is_active=True
                ).filter(exp_unit_bank_q).first()
            )
            if not unit_bank:
                raise ValueError(f'No active Unit Bank account found for {from_u.name}.')
            avail_bank = unit_bank.get_available_balance()
            if avail_bank < calc_amt:
                return Response(
                    {'error': f'Insufficient balance in {unit_bank.account_name}. Available: ₹{avail_bank:,.2f}, Required: ₹{calc_amt:,.2f}'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            payee_name = ''
            if line_items and isinstance(line_items[0], dict):
                payee_name = str(line_items[0].get('worker_name') or line_items[0].get('payee_name') or '').strip()
            pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
            pvno = f"PAY-{pay_cnt:04d}"
            mode_label = f"Bank ({unit_bank.account_name})"
            PaymentEntry.objects.create(
                company=comp, unit=from_u, voucher_no=pvno, posting_date=p_date,
                payment_type='Pay', party_type='Payee', party_name=payee_name or from_u.name,
                mode_of_payment=mode_label, paid_amount=calc_amt, reference_no=req_no,
                remarks=f"{obj.title} ({mode_label})"
            )
            GLEntry.objects.create(
                company=comp, unit=from_u, posting_date=p_date,
                account='Unit Operating Expenses', party_type='Payee', party=payee_name or from_u.name,
                voucher_type='Request Settlement', voucher_no=req_no,
                against=unit_bank.ledger_name, debit=calc_amt, credit=Decimal('0.00'),
                remarks=f"{obj.title} ({req_no})"
            )
            GLEntry.objects.create(
                company=comp, unit=from_u, posting_date=p_date,
                account=unit_bank.ledger_name, party_type=None, party=None,
                voucher_type='Request Settlement', voucher_no=req_no,
                against='Unit Operating Expenses', debit=Decimal('0.00'), credit=calc_amt,
                remarks=f"Paid {req_no} via {unit_bank.account_name}: {obj.title}"
            )
            obj.status = 'COMPLETED_PAID'
            obj.payment_mode = mode_label
            obj.payment_ref_no = req_no
            obj.gl_posted = True
            obj.resolved_by = req_user
            obj.resolution_note = f"Paid directly from {unit_bank.account_name} ({req_no})."
            obj.save(update_fields=[
                'status', 'payment_mode', 'payment_ref_no', 'gl_posted',
                'resolved_by', 'resolution_note', 'updated_at',
            ])

        return Response({
            'id': obj.id,
            'request_no': obj.request_no,
            'status': obj.status,
            'current_approver_role': obj.current_approver_role
        }, status=status.HTTP_201_CREATED)


class DepartmentRequestDetailAPIView(APIView):

    @transaction.atomic
    def put(self, request, pk):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        req_obj = DepartmentRequest.objects.select_for_update().filter(company=comp, id=pk).first()
        if not req_obj:
            return Response({'error': 'Request not found'}, status=status.HTTP_404_NOT_FOUND)
        if req_obj.request_type != 'SALARY':
            return Response({'error': 'Only Salary Sheets can be edited here.'}, status=status.HTTP_400_BAD_REQUEST)
        if req_obj.status != 'OPEN':
            return Response({'error': 'Only open Salary Sheets can be edited.'}, status=status.HTTP_400_BAD_REQUEST)

        data = request.data
        line_items = data.get('line_items')
        if not isinstance(line_items, list) or not line_items:
            return Response({'error': 'At least one salary line item is required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            total_amount = Decimal('0.00')
            for item in line_items:
                if not isinstance(item, dict):
                    raise ValueError('Salary line items must be objects.')
                worker_name = str(item.get('worker_name') or '').strip()
                amount = Decimal(str(item.get('amount') or 0)).quantize(Decimal('0.01'))
                if not worker_name or amount < 0:
                    raise ValueError('Each salary line item must have a worker name and a non-negative amount.')
                total_amount += amount
        except (ValueError, TypeError, ArithmeticError):
            return Response(
                {'error': 'Salary line items must contain valid worker names and amounts.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from_unit = BusinessUnit.objects.filter(
            company=comp,
            id=data.get('from_unit_id'),
            is_active=True,
        ).first()
        if not from_unit or from_unit.unit_type == 'HO':
            return Response({'error': 'Select an active division for this Salary Sheet.'}, status=status.HTTP_400_BAD_REQUEST)

        title = str(data.get('title') or req_obj.title).strip()
        if not title or len(title) > 200:
            return Response({'error': 'Salary Sheet title must be between 1 and 200 characters.'}, status=status.HTTP_400_BAD_REQUEST)

        req_obj.from_unit = from_unit
        req_obj.title = title
        req_obj.details = str(data.get('details') or '')
        req_obj.line_items = line_items
        req_obj.amount = total_amount.quantize(Decimal('0.01'))
        req_obj.requested_by = str(data.get('requested_by') or req_obj.requested_by).strip()
        req_obj.save(update_fields=[
            'from_unit', 'title', 'details', 'line_items', 'amount', 'requested_by', 'updated_at',
        ])
        return Response({
            'id': req_obj.id,
            'request_no': req_obj.request_no,
            'status': req_obj.status,
            'amount': str(req_obj.amount),
        }, status=status.HTTP_200_OK)

    def delete(self, request, pk):
        comp = get_active_company(request)
        req_obj = DepartmentRequest.objects.select_for_update().filter(company=comp, id=pk).first()
        if not req_obj:
            return Response({'error': 'Request not found'}, status=status.HTTP_404_NOT_FOUND)
        if req_obj.status not in ('OPEN', 'RECONFIRM_NEEDED', 'REJECTED'):
            return Response({'error': 'Approved or paid requests cannot be deleted.'}, status=status.HTTP_400_BAD_REQUEST)
        req_obj.delete()
        return Response({'message': 'Deleted'}, status=status.HTTP_200_OK)


class DepartmentRequestResolveAPIView(APIView):

    @transaction.atomic
    def post(self, request, pk):
        from backend.permissions import jwt_user
        comp = get_active_company(request)
        req_obj = DepartmentRequest.objects.filter(company=comp, id=pk).first()
        if not req_obj:
            return Response({'error': 'Request not found'}, status=status.HTTP_404_NOT_FOUND)

        caller = jwt_user(request)
        caller_prof = UserProfile.objects.filter(user=caller).first() if caller else None
        caller_role = str((caller_prof.role if caller_prof else '') or request.headers.get('X-User-Role') or 'ADMIN').strip().upper().replace(' ', '_')
        if caller and caller.is_superuser:
            caller_role = 'ADMIN'
        actor_name = (
            (caller.get_full_name() or caller.username if caller else '')
            or request.data.get('resolved_by')
            or request.headers.get('X-Username')
            or 'Authorized User'
        ).strip()

        action = (request.data.get('action') or 'PAY_AND_POST').upper()
        note = (request.data.get('resolution_note') or '').strip()

        if action == 'PAY_SALARY':
            if caller_role not in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY'):
                return Response({'error': 'Only Accounts Department or Owner/CA can pay salary sheets.'}, status=status.HTTP_403_FORBIDDEN)
            if req_obj.request_type != 'SALARY':
                return Response({'error': 'Pay is available only for Salary Sheets.'}, status=status.HTTP_400_BAD_REQUEST)
            if req_obj.status != 'APPROVED':
                return Response({'error': 'Salary Sheet must be approved before payment.'}, status=status.HTTP_400_BAD_REQUEST)

            line_items = [dict(item) if isinstance(item, dict) else item for item in (req_obj.line_items or [])]
            existing_paid_parties = {
                str(p or '').strip().lower()
                for p in GLEntry.objects.filter(
                    company=comp,
                    voucher_no=req_obj.request_no,
                    voucher_type='Salary Payout',
                    is_cancelled=False,
                ).values_list('party', flat=True)
                if str(p or '').strip()
            }

            raw_indices = request.data.get('worker_indices')
            if raw_indices is None and request.data.get('worker_index') is not None:
                raw_indices = [request.data.get('worker_index')]
            requested_indices = None
            if raw_indices is not None:
                try:
                    requested_indices = {int(x) for x in raw_indices}
                except (TypeError, ValueError):
                    return Response({'error': 'Invalid worker_indices parameter.'}, status=status.HTTP_400_BAD_REQUEST)

            selected_indices = []
            cash_total = Decimal('0.00')
            bank_total = Decimal('0.00')
            any_unpaid_before = False
            for idx, item in enumerate(line_items):
                if not isinstance(item, dict):
                    continue
                worker_name = str(
                    item.get('worker_name') or item.get('employee_name') or
                    item.get('payee_name') or item.get('item_name') or item.get('name') or ''
                ).strip()
                if not worker_name:
                    continue
                is_already_paid = bool(item.get('is_paid')) or (worker_name.lower() in existing_paid_parties)
                if not is_already_paid:
                    any_unpaid_before = True
                if requested_indices is not None and idx not in requested_indices:
                    continue
                if is_already_paid:
                    continue
                net = Decimal(str(item.get('amount') or item.get('net_amount') or item.get('net_salary') or 0)).quantize(Decimal('0.01'))
                if net < 0:
                    return Response({'error': 'Salary payout amounts cannot be negative.'}, status=status.HTTP_400_BAD_REQUEST)
                selected_indices.append(idx)
                payout_mode = str(item.get('payout_mode') or item.get('payment_mode') or 'BANK').strip().upper()
                if payout_mode == 'CASH':
                    cash_total += net
                else:
                    bank_total += net

            if not any_unpaid_before:
                return Response({'error': 'This Salary Sheet has already been paid.'}, status=status.HTTP_400_BAD_REQUEST)
            if not selected_indices:
                return Response({'error': 'Selected worker(s) are already paid or invalid.'}, status=status.HTTP_400_BAD_REQUEST)

            cash_total = cash_total.quantize(Decimal('0.01'))
            bank_total = bank_total.quantize(Decimal('0.01'))
            if cash_total + bank_total <= 0:
                return Response({'error': 'Salary Sheet has no payable worker amounts.'}, status=status.HTTP_400_BAD_REQUEST)

            if cash_total:
                BusinessUnit.objects.select_for_update().get(pk=req_obj.from_unit_id)
                cash_balance = GLEntry.objects.filter(
                    company=comp,
                    unit=req_obj.from_unit,
                    account='Unit Petty Cash',
                    is_cancelled=False,
                ).aggregate(
                    debit_total=Sum('debit'),
                    credit_total=Sum('credit'),
                )
                available_cash = (
                    (cash_balance['debit_total'] or Decimal('0.00')) -
                    (cash_balance['credit_total'] or Decimal('0.00'))
                ).quantize(Decimal('0.01'))
                if available_cash < cash_total:
                    return Response(
                        {'error': 'Insufficient Unit Petty Cash balance. Withdraw cash from Unit Bank first.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            bank_obj = None
            if bank_total:
                sal_unit_bank_q = (
                    Q(unit=req_obj.from_unit) | Q(unit__isnull=True)
                    if req_obj.from_unit.unit_type == 'HO'
                    else Q(unit=req_obj.from_unit)
                )
                bank_obj = CompanyBankAccount.objects.select_for_update().filter(
                    company=comp,
                    id=request.data.get('bank_account_id'),
                    is_active=True,
                ).filter(sal_unit_bank_q).first()
                if not bank_obj:
                    return Response(
                        {'error': 'Select an active Unit Bank account for this division.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                available_bank = bank_obj.get_available_balance()
                if available_bank < bank_total:
                    return Response(
                        {'error': 'Insufficient balance in selected Unit Bank account.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            try:
                sync_salary_request_gl(
                    req_obj,
                    include_payout=True,
                    payout_bank_account=bank_obj,
                    worker_indices=selected_indices,
                )
            except ValueError as exc:
                return Response({'error': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

            paid_date_str = str(timezone.now().date())
            ref_no_val = (request.data.get('payment_ref_no') or req_obj.request_no).strip()
            for idx in selected_indices:
                item = line_items[idx]
                p_mode = str(item.get('payout_mode') or item.get('payment_mode') or 'BANK').strip().upper()
                item['is_paid'] = True
                item['paid_date'] = paid_date_str
                item['paid_by'] = actor_name
                item['paid_account'] = 'Unit Petty Cash' if p_mode == 'CASH' else (bank_obj.account_name if bank_obj else 'Unit Bank')
                item['paid_ref_no'] = ref_no_val

            all_paid = True
            paid_count = 0
            total_payable_count = 0
            for item in line_items:
                if not isinstance(item, dict):
                    continue
                w_name = str(
                    item.get('worker_name') or item.get('employee_name') or
                    item.get('payee_name') or item.get('item_name') or item.get('name') or ''
                ).strip()
                if not w_name:
                    continue
                total_payable_count += 1
                if item.get('is_paid') or w_name.lower() in existing_paid_parties:
                    paid_count += 1
                else:
                    all_paid = False

            req_obj.line_items = line_items
            req_obj.status = 'COMPLETED_PAID' if all_paid else 'APPROVED'
            req_obj.resolved_by = actor_name
            req_obj.payment_mode = 'Mixed' if cash_total and bank_total else ('Cash' if cash_total else 'Bank/UPI')
            req_obj.payment_ref_no = ref_no_val
            req_obj.gl_posted = True
            req_obj.resolution_note = note or (
                f"Salary paid from Unit Petty Cash and Unit Bank for {req_obj.request_no}."
                if all_paid
                else f"Partial salary payout: {paid_count}/{total_payable_count} workers paid for {req_obj.request_no}."
            )
            req_obj.save(update_fields=[
                'line_items', 'status', 'resolved_by', 'payment_mode', 'payment_ref_no',
                'gl_posted', 'resolution_note', 'updated_at',
            ])
            return Response({
                'id': req_obj.id,
                'request_no': req_obj.request_no,
                'status': req_obj.status,
                'gl_posted': True,
                'paid_workers_count': paid_count,
                'total_workers_count': total_payable_count,
                'message': (
                    'Salary paid and General Ledger posted.'
                    if all_paid
                    else f'Paid {len(selected_indices)} worker(s) ({paid_count}/{total_payable_count} paid) & posted to GL.'
                ),
            })

        # Step 2: Approval by Manager / GM / CEO / CA / Owner (Enforcing Limit Ladder)
        if action == 'APPROVE':
            limits, _ = ApprovalLimitSetting.objects.get_or_create(company=comp)
            amt = Decimal(str(req_obj.amount or 0))
            role_limits = {
                'MANAGER': Decimal(str(limits.manager_limit or 0)),
                'GM': Decimal(str(limits.gm_limit or 0)),
                'CEO': Decimal(str(limits.ceo_limit or 0)),
                'CA': Decimal(str(limits.ca_limit or 0)),
                'HEADOFFICE_(CA)': Decimal(str(limits.ca_limit or 0)),
                'HEADOFFICE_CA': Decimal(str(limits.ca_limit or 0)),
            }
            if caller_role not in ('ADMIN', 'OWNER'):
                allowed_lim = role_limits.get(caller_role, Decimal('0'))
                if allowed_lim <= 0 or amt > allowed_lim:
                    return Response(
                        {'error': f"Your approval limit is ₹{allowed_lim:,.2f}. Request amount ₹{amt:,.2f} exceeds your limit and must be approved by a higher authority."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
            req_obj.status = 'APPROVED'
            req_obj.approved_by_name = actor_name
            req_obj.approved_by_role = caller_role
            req_obj.reconfirm_note = ''
            if note:
                req_obj.resolution_note = note
            req_obj.save(update_fields=['status', 'approved_by_name', 'approved_by_role', 'reconfirm_note', 'resolution_note', 'updated_at'])
            return Response({'id': req_obj.id, 'status': req_obj.status, 'approved_by_name': req_obj.approved_by_name, 'approved_by_role': req_obj.approved_by_role})

        # Accounts asks for Re-confirmation if something is unclear
        if action == 'RECONFIRM':
            if not note:
                return Response({'error': 'Please enter a re-confirmation note / question.'}, status=status.HTTP_400_BAD_REQUEST)
            req_obj.status = 'RECONFIRM_NEEDED'
            req_obj.reconfirm_note = note
            req_obj.save(update_fields=['status', 'reconfirm_note', 'updated_at'])
            return Response({'id': req_obj.id, 'status': req_obj.status, 'reconfirm_note': req_obj.reconfirm_note})

        # Step 6: Department acknowledges & clears after receiving money/slip
        if action == 'ACCEPT_CLEAR':
            if req_obj.request_type == 'SALARY' and req_obj.status != 'COMPLETED_PAID':
                return Response(
                    {'error': 'Salary Sheet must be paid before it can be accepted and cleared.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            req_obj.status = 'CLOSED'
            if note:
                req_obj.resolution_note = f"{req_obj.resolution_note} | Dept Cleared: {note}".strip(' |')
            req_obj.save(update_fields=['status', 'resolution_note', 'updated_at'])
            return Response({'id': req_obj.id, 'status': 'CLOSED'})

        if action == 'REJECT':
            req_obj.status = 'REJECTED'
            req_obj.resolved_by = actor_name
            req_obj.resolution_note = note
            req_obj.save(update_fields=['status', 'resolved_by', 'resolution_note', 'updated_at'])
            return Response({'id': req_obj.id, 'status': req_obj.status})

        # Step 4 & 5: Accounts Department Executes Transaction & Auto-Posts GL Immediately
        if caller_role not in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY'):
            return Response({'error': 'Only Accounts Department or Owner/CA can execute bank/cash payouts.'}, status=status.HTTP_403_FORBIDDEN)

        if req_obj.status not in ('APPROVED', 'OPEN'):
            if req_obj.status in ('COMPLETED_PAID', 'CLOSED'):
                return Response({'id': req_obj.id, 'status': req_obj.status})
            return Response({'error': 'Request must be Approved before Accounts can process payment.'}, status=status.HTTP_400_BAD_REQUEST)

        payment_mode = (request.data.get('payment_mode') or 'BANK').upper()
        bank_account_id = request.data.get('bank_account_id')
        target_unit_bank_id = request.data.get('target_unit_bank_id')
        if req_obj.request_type == 'SALARY' and payment_mode != 'FUND_UNIT_BANK':
            return Response(
                {'error': 'Use the Salary Sheet Pay action to disburse workers.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if req_obj.request_type == 'SALARY' and payment_mode == 'FUND_UNIT_BANK' and req_obj.status != 'APPROVED':
            return Response(
                {'error': 'Salary Sheet must be approved before Unit Bank funding.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        ref_no = (request.data.get('payment_ref_no') or req_obj.request_no).strip()

        p_date = timezone.now().date()
        override_amt = request.data.get('transfer_amount')
        amt = Decimal(str(override_amt if override_amt not in (None, '') else (req_obj.amount or 0))).quantize(Decimal('0.01'))
        if amt <= 0:
            return Response({'error': 'Transfer amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)
        ho_unit = BusinessUnit.objects.filter(company=comp, unit_type='HO').first() or req_obj.from_unit

        bank_obj = None
        if payment_mode == 'CASH':
            pay_ledger = 'Cash-in-Hand'
            mode_label = 'Cash'
        else:
            bank_obj = (
                CompanyBankAccount.objects.select_for_update().filter(company=comp, id=bank_account_id, is_active=True).first()
                if bank_account_id
                else CompanyBankAccount.objects.select_for_update().filter(company=comp, unit=req_obj.from_unit, is_active=True).first()
                or CompanyBankAccount.objects.select_for_update().filter(company=comp, is_active=True).first()
            )
            pay_ledger = bank_obj.ledger_name if bank_obj else 'Bank Account'
            mode_label = f"Bank ({bank_obj.account_name})" if bank_obj else 'Bank'
            if payment_mode != 'FUND_UNIT_BANK' and bank_obj:
                avail_bank = bank_obj.get_available_balance()
                if avail_bank < amt:
                    return Response(
                        {'error': f"Insufficient balance in {bank_obj.account_name}. Available: ₹{avail_bank:,.2f}, Required: ₹{amt:,.2f}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

        if amt > 0 and req_obj.request_type in ('SALARY', 'EXPENSE', 'PETTY_TOPUP'):
            if payment_mode == 'FUND_UNIT_BANK':
                if ho_unit and req_obj.from_unit_id == ho_unit.id:
                    return Response(
                        {'error': 'Head Office cannot transfer funds to itself via Fund Unit Bank. Select a Head Office Bank and click Pay directly.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                ho_bank = (
                    CompanyBankAccount.objects.filter(
                        company=comp, id=bank_account_id, is_active=True
                    ).filter(Q(unit__unit_type='HO') | Q(unit__isnull=True)).first()
                    if bank_account_id
                    else CompanyBankAccount.objects.filter(
                        company=comp, is_active=True
                    ).filter(Q(unit__unit_type='HO') | Q(unit__isnull=True)).first()
                )
                unit_bank = (
                    CompanyBankAccount.objects.filter(
                        company=comp, id=target_unit_bank_id, unit=req_obj.from_unit, is_active=True
                    ).first()
                    if target_unit_bank_id
                    else CompanyBankAccount.objects.filter(company=comp, unit=req_obj.from_unit, is_active=True).first()
                )
                if not ho_bank or not unit_bank:
                    return Response(
                        {'error': 'Select an active Head Office Bank and an active Unit Bank account.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                ho_ledger = ho_bank.ledger_name if ho_bank else 'Bank Account'
                unit_ledger = unit_bank.ledger_name if unit_bank else 'Bank Account'
                unit_bank_label = unit_bank.account_name if unit_bank else f"{req_obj.from_unit.name} Bank"
                ho_bank_label = ho_bank.account_name if ho_bank else 'HO Bank'

                existing_funding = GLEntry.objects.filter(
                    company=comp,
                    voucher_no=req_obj.request_no,
                    voucher_type='Unit Bank Funding',
                    is_cancelled=False,
                ).exists()
                if existing_funding:
                    if req_obj.request_type == 'SALARY':
                        return Response({
                            'id': req_obj.id,
                            'request_no': req_obj.request_no,
                            'status': req_obj.status,
                            'message': 'Unit Bank funding is already posted. The Salary Sheet remains unpaid.',
                        })
                    return Response({'error': 'Unit Bank funding is already posted for this request.'}, status=status.HTTP_400_BAD_REQUEST)

                pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
                pvno = f"PAY-{pay_cnt:04d}"
                PaymentEntry.objects.create(
                    company=comp, unit=ho_unit, voucher_no=pvno, posting_date=p_date,
                    payment_type='Internal Transfer', party_type='Division Bank', party_name=f"{req_obj.from_unit.name} ({unit_bank_label})",
                    mode_of_payment=f"HO Bank ({ho_bank_label}) -> Unit Bank ({unit_bank_label})", paid_amount=amt, reference_no=ref_no,
                    remarks=f"Transferred {amt:.2f} from {ho_bank_label} to {unit_bank_label} for {req_obj.request_no} ({req_obj.title})"
                )

                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account='Inter-Division Receivable', party_type='Division', party=req_obj.from_unit.name, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against=ho_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"Accounts Funded {unit_bank_label} ({req_obj.from_unit.name}) for {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=ho_ledger, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against=req_obj.from_unit.name, debit=Decimal('0.00'), credit=amt, remarks=f"Transferred to {unit_bank_label} for {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account=unit_ledger, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against='Accounts Dept', debit=amt, credit=Decimal('0.00'), remarks=f"Funds received in {unit_bank_label} for {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Inter-Division Payable', party_type='Division', party=ho_unit.name, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against=unit_ledger, debit=Decimal('0.00'), credit=amt, remarks=f"Payable to HO for {req_obj.request_no}")

                mode_label = f"Funded Unit Bank ({unit_bank_label})"
                if req_obj.request_type == 'SALARY':
                    req_obj.payment_mode = mode_label
                    req_obj.payment_ref_no = ref_no
                    req_obj.resolution_note = f"Unit Bank funded by HO. Salary Sheet remains unpaid until Pay is used."
                    req_obj.save(update_fields=['payment_mode', 'payment_ref_no', 'resolution_note', 'updated_at'])
                    return Response({
                        'id': req_obj.id,
                        'request_no': req_obj.request_no,
                        'status': req_obj.status,
                        'gl_posted': True,
                        'message': 'Unit Bank funded. Salary Sheet remains unpaid; use Pay to disburse salaries.',
                    })
            elif req_obj.request_type == 'PETTY_TOPUP':
                cnt = UnitPettyCashTransaction.objects.filter(company=comp, voucher_no__startswith='PCA').count() + 1
                vno = f"PCA-{cnt:04d}"
                UnitPettyCashTransaction.objects.create(
                    company=comp, unit=req_obj.from_unit, voucher_no=vno, posting_date=p_date,
                    txn_type='HO_ALLOCATION', party_or_payee=f"Accounts Dept ({mode_label})",
                    expense_head='Petty Cash Top-Up', amount=amt,
                    description=f"Completed Request {req_obj.request_no}: {req_obj.title}",
                    created_by=actor_name, sent_to_ho=True
                )
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account='Inter-Division Receivable', party_type='Division', party=req_obj.from_unit.name, voucher_type='Petty Cash Allocation', voucher_no=vno, against=pay_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"Paid {req_obj.request_no} ({mode_label})")
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=pay_ledger, voucher_type='Petty Cash Allocation', voucher_no=vno, against=req_obj.from_unit.name, debit=Decimal('0.00'), credit=amt, remarks=f"Paid {req_obj.request_no} ({mode_label})")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Unit Petty Cash', voucher_type='Petty Cash Allocation', voucher_no=vno, against='Accounts Dept', debit=amt, credit=Decimal('0.00'), remarks=f"Cash Received for {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Inter-Division Payable', party_type='Division', party=ho_unit.name, voucher_type='Petty Cash Allocation', voucher_no=vno, against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt, remarks=f"Payable for {req_obj.request_no}")
            else:
                exp_acc = 'Worker Wages & Salary' if req_obj.request_type == 'SALARY' else 'Unit Operating Expenses'
                payee_name = ''
                if isinstance(req_obj.line_items, list) and req_obj.line_items and isinstance(req_obj.line_items[0], dict):
                    payee_name = str(
                        req_obj.line_items[0].get('worker_name')
                        or req_obj.line_items[0].get('payee_name')
                        or ''
                    ).strip()
                bank_unit = (bank_obj.unit if bank_obj and bank_obj.unit else ho_unit) if payment_mode != 'CASH' else ho_unit
                if payment_mode == 'CASH' and bank_unit and bank_unit.id == req_obj.from_unit_id:
                    # Paying a unit's own cash expense (including Head Office) uses its Unit Petty Cash Counter.
                    pay_ledger = 'Unit Petty Cash'
                    cash_bal_agg = GLEntry.objects.filter(
                        company=comp, unit=req_obj.from_unit, account='Unit Petty Cash', is_cancelled=False,
                    ).aggregate(debit_total=Sum('debit'), credit_total=Sum('credit'))
                    avail_cash = (
                        (cash_bal_agg['debit_total'] or Decimal('0.00')) -
                        (cash_bal_agg['credit_total'] or Decimal('0.00'))
                    ).quantize(Decimal('0.01'))
                    if avail_cash < amt:
                        return Response(
                            {'error': f"Insufficient Cash-on-Hand in {req_obj.from_unit.name} Counter (Available: ₹{avail_cash:,.2f}, Required: ₹{amt:,.2f}). First do 'Bank Cash Withdrawal (+)'."},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                if bank_unit and bank_unit.id == req_obj.from_unit_id and (payment_mode == 'CASH' or bank_obj):
                    # Paid directly from the Division/HO's own Bank Account or Cash Counter: no self inter-division entry.
                    pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
                    pvno = f"PAY-{pay_cnt:04d}"
                    PaymentEntry.objects.create(
                        company=comp, unit=req_obj.from_unit, voucher_no=pvno, posting_date=p_date,
                        payment_type='Pay', party_type='Payee', party_name=payee_name or req_obj.from_unit.name,
                        mode_of_payment=mode_label, paid_amount=amt, reference_no=ref_no,
                        remarks=f"{req_obj.title} ({mode_label}) — {note}"
                    )
                    GLEntry.objects.create(
                        company=comp, unit=req_obj.from_unit, posting_date=p_date,
                        account=exp_acc, party_type='Payee', party=payee_name or req_obj.from_unit.name,
                        voucher_type='Request Settlement', voucher_no=req_obj.request_no,
                        against=pay_ledger, debit=amt, credit=Decimal('0.00'),
                        remarks=f"{req_obj.title} ({req_obj.request_no})"
                    )
                    GLEntry.objects.create(
                        company=comp, unit=req_obj.from_unit, posting_date=p_date,
                        account=pay_ledger, party_type=None, party=None,
                        voucher_type='Request Settlement', voucher_no=req_obj.request_no,
                        against=exp_acc, debit=Decimal('0.00'), credit=amt,
                        remarks=f"Paid {req_obj.request_no} ({mode_label}): {req_obj.title}"
                    )
                else:
                    pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
                    pvno = f"PAY-{pay_cnt:04d}"
                    PaymentEntry.objects.create(
                        company=comp, unit=bank_unit, voucher_no=pvno, posting_date=p_date,
                        payment_type='Pay', party_type='Unit Expense', party_name=f"{req_obj.from_unit.name} ({exp_acc})",
                        mode_of_payment=mode_label, paid_amount=amt, reference_no=ref_no,
                        remarks=f"{req_obj.title} ({mode_label}) — {note}"
                    )
                    GLEntry.objects.create(company=comp, unit=bank_unit, posting_date=p_date, account='Inter-Division Receivable', party_type='Division', party=req_obj.from_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=pay_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"Paid via {mode_label} for {req_obj.from_unit.name}: {req_obj.title}")
                    GLEntry.objects.create(company=comp, unit=bank_unit, posting_date=p_date, account=pay_ledger, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=req_obj.from_unit.name, debit=Decimal('0.00'), credit=amt, remarks=f"Paid {req_obj.request_no} ({mode_label}): {req_obj.title}")
                    GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account=exp_acc, party_type='Payee', party=payee_name or req_obj.from_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against='Accounts Dept', debit=amt, credit=Decimal('0.00'), remarks=f"{req_obj.title} ({req_obj.request_no})")
                    GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Inter-Division Payable', party_type='Division', party=bank_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=exp_acc, debit=Decimal('0.00'), credit=amt, remarks=f"Payable to {bank_unit.name} for {req_obj.request_no}")

        req_obj.status = 'COMPLETED_PAID'
        req_obj.resolved_by = actor_name
        req_obj.payment_mode = mode_label
        req_obj.payment_ref_no = ref_no
        req_obj.gl_posted = True
        req_obj.resolution_note = note or f"Completed & GL Posted via {mode_label} (Ref: {ref_no}). Cash/Transfer sent to department."
        req_obj.save(update_fields=['status', 'resolved_by', 'payment_mode', 'payment_ref_no', 'gl_posted', 'resolution_note', 'updated_at'])
        split = _salary_treasury_split(req_obj, amt)
        return Response({
            'id': req_obj.id,
            'request_no': req_obj.request_no,
            'status': 'COMPLETED_PAID',
            'gl_posted': True,
            'worker_bank_payout': float(split['worker_bank_payout']),
            'unit_cash_withdrawal': float(split['unit_cash_withdrawal']),
            'surplus_unit_bank_balance': float(split['surplus_unit_bank_balance']),
            'message': 'Completed, Cash/Transfer sent & GL posted automatically.'
        })


class ApprovalLimitSettingAPIView(APIView):

    def get(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'manager_limit': 25000, 'gm_limit': 100000, 'ceo_limit': 500000, 'ca_limit': 1000000})
        obj, _ = ApprovalLimitSetting.objects.get_or_create(company=comp)
        return Response({
            'company_id': comp.id,
            'manager_limit': float(obj.manager_limit),
            'gm_limit': float(obj.gm_limit),
            'ceo_limit': float(obj.ceo_limit),
            'ca_limit': float(obj.ca_limit),
        })

    def post(self, request):
        from backend.permissions import jwt_user
        caller = jwt_user(request)
        if caller and not caller.is_superuser:
            prof = UserProfile.objects.filter(user=caller).first()
            r = str((prof.role if prof else '') or '').strip().upper()
            if r not in ('ADMIN', 'OWNER'):
                return Response({'error': 'Only Owner / Admin can modify approval limits.'}, status=status.HTTP_403_FORBIDDEN)
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        obj, _ = ApprovalLimitSetting.objects.get_or_create(company=comp)
        data = request.data or {}
        if 'manager_limit' in data:
            obj.manager_limit = Decimal(str(data['manager_limit'] or 0))
        if 'gm_limit' in data:
            obj.gm_limit = Decimal(str(data['gm_limit'] or 0))
        if 'ceo_limit' in data:
            obj.ceo_limit = Decimal(str(data['ceo_limit'] or 0))
        if 'ca_limit' in data:
            obj.ca_limit = Decimal(str(data['ca_limit'] or 0))
        obj.save()
        return Response({
            'message': 'Approval matrix updated successfully!',
            'manager_limit': float(obj.manager_limit),
            'gm_limit': float(obj.gm_limit),
            'ceo_limit': float(obj.ceo_limit),
            'ca_limit': float(obj.ca_limit),
        })


class DocumentQueryFlagAPIView(APIView):

    def get(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response([])
        qs = DocumentQueryFlag.objects.filter(company=comp).select_related('unit')
        doc_type = request.query_params.get('doc_type')
        doc_ref = request.query_params.get('doc_ref')
        if doc_type:
            qs = qs.filter(doc_type__iexact=doc_type)
        if doc_ref:
            qs = qs.filter(doc_ref__iexact=doc_ref)
        return Response([
            {
                'id': f.id,
                'unit_name': f.unit.name if f.unit else 'All Divisions',
                'doc_type': f.doc_type,
                'doc_ref': f.doc_ref,
                'entry_created_by': f.entry_created_by,
                'flagged_by_name': f.flagged_by_name,
                'flagged_by_role': f.flagged_by_role,
                'query_message': f.query_message,
                'staff_reply': f.staff_reply,
                'is_resolved': f.is_resolved,
                'created_at': f.created_at.strftime('%Y-%m-%d %H:%M'),
            }
            for f in qs
        ])

    def post(self, request):
        from backend.permissions import jwt_user
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        data = request.data or {}
        action = (data.get('action') or 'CREATE').upper()

        if action == 'REPLY':
            flag_id = data.get('id')
            f = DocumentQueryFlag.objects.filter(company=comp, id=flag_id).first()
            if not f:
                return Response({'error': 'Query flag not found'}, status=status.HTTP_404_NOT_FOUND)
            f.staff_reply = (data.get('staff_reply') or '').strip()
            f.is_resolved = bool(data.get('is_resolved', True))
            f.save(update_fields=['staff_reply', 'is_resolved', 'updated_at'])
            return Response({'id': f.id, 'is_resolved': f.is_resolved, 'staff_reply': f.staff_reply})

        caller = jwt_user(request)
        prof = UserProfile.objects.filter(user=caller).first() if caller else None
        role_str = str((prof.role if prof else '') or request.headers.get('X-User-Role') or 'MANAGER').strip()
        name_str = ((caller.get_full_name() or caller.username) if caller else '') or request.headers.get('X-Username') or 'Reviewer'
        u = resolve_active_unit(request, comp)

        f = DocumentQueryFlag.objects.create(
            company=comp,
            unit=u if (u and u.unit_type != 'HO') else None,
            doc_type=(data.get('doc_type') or 'Voucher').strip(),
            doc_ref=(data.get('doc_ref') or '').strip(),
            entry_created_by=(data.get('entry_created_by') or '').strip(),
            flagged_by_name=name_str,
            flagged_by_role=role_str,
            query_message=(data.get('query_message') or '').strip(),
        )
        return Response({'id': f.id, 'message': 'Query sent to entry creator!'}, status=status.HTTP_201_CREATED)
