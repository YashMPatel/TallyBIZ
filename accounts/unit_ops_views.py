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
    CompanyBankAccount
)
from .views import get_active_company, resolve_active_unit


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
        bank_obj = CompanyBankAccount.objects.filter(company=comp, id=bank_id).first() if bank_id else None
        if txn_type in ('BANK_WITHDRAWAL', 'CASH_DEPOSIT') and unit_obj.unit_type != 'HO':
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
        elif not bank_obj and txn_type in ('BANK_WITHDRAWAL', 'CASH_DEPOSIT', 'HO_ALLOCATION'):
            bank_obj = (
                CompanyBankAccount.objects.filter(company=comp, unit=unit_obj, is_active=True).first()
                or CompanyBankAccount.objects.filter(company=comp, is_active=True).first()
            )
        bank_ledger = bank_obj.ledger_name if bank_obj else 'Bank Account'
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
        comp = get_active_company(request)
        if not comp:
            return Response([])
        u = resolve_active_unit(request, comp)
        qs = DepartmentRequest.objects.filter(company=comp).select_related('from_unit', 'to_unit')
        if u and u.unit_type != 'HO':
            qs = qs.filter(Q(from_unit=u) | Q(to_unit=u))

        rows = [
            {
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
                'line_items': r.line_items or [],
                'amount': float(r.amount),
                'status': r.status,
                'requested_by': r.requested_by,
                'resolved_by': r.resolved_by,
                'resolution_note': r.resolution_note,
            }
            for r in qs
        ]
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
        else:
            to_u = BusinessUnit.objects.filter(company=comp, unit_type='HO').first()

        cnt = DepartmentRequest.objects.filter(company=comp).count() + 1
        req_no = f"REQ-{cnt:04d}"

        line_items = data.get('line_items') or []
        calc_amt = Decimal(str(data.get('amount') or 0)).quantize(Decimal('0.01'))
        if line_items and calc_amt <= 0:
            calc_amt = sum(Decimal(str(x.get('amount') or 0)) for x in line_items).quantize(Decimal('0.01'))

        obj = DepartmentRequest.objects.create(
            company=comp,
            from_unit=from_u,
            to_unit=to_u,
            request_no=req_no,
            posting_date=data.get('posting_date') or timezone.now().date(),
            request_type=req_type,
            title=(data.get('title') or f"{req_type} Request").strip(),
            details=(data.get('details') or '').strip(),
            line_items=line_items,
            amount=calc_amt,
            status='OPEN',
            requested_by=(data.get('requested_by') or request.headers.get('X-Username') or 'Unit Staff').strip(),
        )
        return Response({'id': obj.id, 'request_no': obj.request_no, 'status': obj.status}, status=status.HTTP_201_CREATED)


class DepartmentRequestDetailAPIView(APIView):

    @transaction.atomic
    def put(self, request, pk):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        req_obj = DepartmentRequest.objects.filter(company=comp, id=pk).first()
        if not req_obj:
            return Response({'error': 'Request not found'}, status=status.HTTP_404_NOT_FOUND)
        if req_obj.status != 'OPEN':
            return Response({'error': 'Only OPEN requests can be edited'}, status=status.HTTP_400_BAD_REQUEST)

        data = request.data
        if 'title' in data and str(data.get('title') or '').strip():
            req_obj.title = str(data['title']).strip()
        if 'details' in data:
            req_obj.details = str(data.get('details') or '').strip()
        if 'from_unit_id' in data and data.get('from_unit_id'):
            from_u = BusinessUnit.objects.filter(company=comp, id=data['from_unit_id']).first()
            if from_u:
                req_obj.from_unit = from_u
        if 'line_items' in data and isinstance(data.get('line_items'), list):
            req_obj.line_items = data['line_items']
            calc_amt = sum(Decimal(str(x.get('amount') or 0)) for x in req_obj.line_items).quantize(Decimal('0.01'))
            req_obj.amount = calc_amt
        elif 'amount' in data:
            req_obj.amount = Decimal(str(data.get('amount') or 0)).quantize(Decimal('0.01'))

        req_obj.save()
        return Response({
            'id': req_obj.id,
            'request_no': req_obj.request_no,
            'status': req_obj.status,
            'amount': float(req_obj.amount),
        })


class DepartmentRequestResolveAPIView(APIView):

    @transaction.atomic
    def post(self, request, pk):
        comp = get_active_company(request)
        req_obj = DepartmentRequest.objects.filter(company=comp, id=pk).first()
        if not req_obj:
            return Response({'error': 'Request not found'}, status=status.HTTP_404_NOT_FOUND)

        action = (request.data.get('action') or 'CLOSE').upper()
        resolver = (request.data.get('resolved_by') or request.headers.get('X-Username') or 'Head Office').strip()
        note = (request.data.get('resolution_note') or '').strip()
        payment_mode = (request.data.get('payment_mode') or 'BANK').upper()
        bank_account_id = request.data.get('bank_account_id')
        target_unit_bank_id = request.data.get('target_unit_bank_id')

        if action == 'REJECT':
            req_obj.status = 'REJECTED'
            req_obj.resolved_by = resolver
            req_obj.resolution_note = note
            req_obj.save(update_fields=['status', 'resolved_by', 'resolution_note', 'updated_at'])
            return Response({'id': req_obj.id, 'status': req_obj.status})

        if req_obj.status == 'CLOSED':
            return Response({'id': req_obj.id, 'status': 'CLOSED'})

        p_date = timezone.now().date()
        amt = Decimal(str(req_obj.amount or 0)).quantize(Decimal('0.01'))
        ho_unit = BusinessUnit.objects.filter(company=comp, unit_type='HO').first() or req_obj.from_unit

        if payment_mode == 'CASH':
            pay_ledger = 'Cash-in-Hand'
            mode_label = 'Cash'
        else:
            bank_obj = (
                CompanyBankAccount.objects.filter(company=comp, id=bank_account_id).first()
                if bank_account_id
                else CompanyBankAccount.objects.filter(company=comp, is_active=True).first()
            )
            pay_ledger = bank_obj.ledger_name if bank_obj else 'Bank Account'
            mode_label = f"Bank ({bank_obj.account_name})" if bank_obj else 'Bank'

        if amt > 0 and req_obj.request_type in ('SALARY', 'EXPENSE', 'PETTY_TOPUP'):
            if payment_mode == 'FUND_UNIT_BANK':
                ho_bank = (
                    CompanyBankAccount.objects.filter(company=comp, id=bank_account_id).first()
                    if bank_account_id
                    else CompanyBankAccount.objects.filter(company=comp, is_active=True).first()
                )
                unit_bank = (
                    CompanyBankAccount.objects.filter(company=comp, id=target_unit_bank_id).first()
                    if target_unit_bank_id
                    else CompanyBankAccount.objects.filter(company=comp, unit=req_obj.from_unit, is_active=True).first()
                )
                if not unit_bank:
                    unit_bank = CompanyBankAccount.objects.filter(company=comp, is_active=True).exclude(id=ho_bank.id if ho_bank else 0).first() or ho_bank

                ho_ledger = ho_bank.ledger_name if ho_bank else 'Bank Account'
                unit_ledger = unit_bank.ledger_name if unit_bank else 'Bank Account'
                unit_bank_label = unit_bank.account_name if unit_bank else f"{req_obj.from_unit.name} Bank"
                ho_bank_label = ho_bank.account_name if ho_bank else 'HO Bank'

                items = req_obj.line_items or []
                cash_part = sum(Decimal(str(x.get('amount') or 0)) for x in items if str(x.get('payout_mode') or '').upper() == 'CASH').quantize(Decimal('0.01'))
                bank_part = (amt - cash_part).quantize(Decimal('0.01'))

                pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
                pvno = f"PAY-{pay_cnt:04d}"
                PaymentEntry.objects.create(
                    company=comp, unit=ho_unit, voucher_no=pvno, posting_date=p_date,
                    payment_type='Internal Transfer', party_type='Division Bank', party_name=f"{req_obj.from_unit.name} ({unit_bank_label})",
                    mode_of_payment=f"HO Bank ({ho_bank_label}) -> Unit Bank ({unit_bank_label})", paid_amount=amt, reference_no=req_obj.request_no,
                    remarks=f"Funded {unit_bank_label} for {req_obj.request_no} ({req_obj.title}) | Bank/UPI: {bank_part}, Cash Withdrawal: {cash_part}"
                )

                # 1. HO transfers funds from HO Bank -> Unit Allocated Bank
                if ho_ledger != unit_ledger:
                    GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=unit_ledger, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against=ho_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"HO Funded {unit_bank_label} for {req_obj.request_no}: {req_obj.title}")
                    GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=ho_ledger, voucher_type='Unit Bank Funding', voucher_no=req_obj.request_no, against=unit_ledger, debit=Decimal('0.00'), credit=amt, remarks=f"Transferred to {unit_bank_label} for {req_obj.request_no}")

                # 2. Book Division Expense/Salary & Advance recovery against Unit Bank
                exp_acc = 'Worker Wages & Salary' if req_obj.request_type == 'SALARY' else 'Unit Operating Expenses'
                adv_recovered = sum(Decimal(str(x.get('advance_deduction') or 0)) for x in items).quantize(Decimal('0.01'))
                gross_expense = (amt + adv_recovered).quantize(Decimal('0.01'))
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account=exp_acc, party_type='Department', party=req_obj.from_unit.name, voucher_type='Unit Payout', voucher_no=req_obj.request_no, against=unit_ledger, debit=gross_expense, credit=Decimal('0.00'), remarks=f"{req_obj.title} ({req_obj.request_no})")
                if adv_recovered > 0:
                    GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Worker Salary Advance', party_type='Department', party=req_obj.from_unit.name, voucher_type='Unit Payout', voucher_no=req_obj.request_no, against=exp_acc, debit=Decimal('0.00'), credit=adv_recovered, remarks=f"Advance Recovered in {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account=unit_ledger, voucher_type='Unit Payout', voucher_no=req_obj.request_no, against=exp_acc, debit=Decimal('0.00'), credit=amt, remarks=f"Disburse from {unit_bank_label} (Bank/UPI: {bank_part}, Cash Withdraw: {cash_part})")

                mode_label = f"Funded Unit Bank ({unit_bank_label}) from {ho_bank_label}"
                if not note:
                    note = f"HO transferred {amt} to {unit_bank_label}. Unit to withdraw {cash_part} cash & transfer {bank_part} via Bank/UPI."
            elif req_obj.request_type == 'PETTY_TOPUP':
                cnt = UnitPettyCashTransaction.objects.filter(company=comp, voucher_no__startswith='PCA').count() + 1
                vno = f"PCA-{cnt:04d}"
                UnitPettyCashTransaction.objects.create(
                    company=comp, unit=req_obj.from_unit, voucher_no=vno, posting_date=p_date,
                    txn_type='HO_ALLOCATION', party_or_payee=f"Head Office ({mode_label})",
                    expense_head='Petty Cash Top-Up', amount=amt,
                    description=f"Approved Request {req_obj.request_no}: {req_obj.title}",
                    created_by=resolver, sent_to_ho=True
                )
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account='Inter-Division Receivable', party_type='Division', party=req_obj.from_unit.name, voucher_type='Petty Cash Allocation', voucher_no=vno, against=pay_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"Approved {req_obj.request_no} ({mode_label})")
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=pay_ledger, voucher_type='Petty Cash Allocation', voucher_no=vno, against=req_obj.from_unit.name, debit=Decimal('0.00'), credit=amt, remarks=f"Approved {req_obj.request_no} ({mode_label})")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Unit Petty Cash', voucher_type='Petty Cash Allocation', voucher_no=vno, against='Head Office', debit=amt, credit=Decimal('0.00'), remarks=f"Approved {req_obj.request_no}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Inter-Division Payable', party_type='Division', party=ho_unit.name, voucher_type='Petty Cash Allocation', voucher_no=vno, against='Unit Petty Cash', debit=Decimal('0.00'), credit=amt, remarks=f"Approved {req_obj.request_no}")
            else:
                exp_acc = 'Worker Wages & Salary' if req_obj.request_type == 'SALARY' else 'Unit Operating Expenses'
                pay_cnt = PaymentEntry.objects.filter(company=comp).count() + 1
                pvno = f"PAY-{pay_cnt:04d}"
                PaymentEntry.objects.create(
                    company=comp, unit=ho_unit, voucher_no=pvno, posting_date=p_date,
                    payment_type='Pay', party_type='Unit Expense', party_name=f"{req_obj.from_unit.name} ({exp_acc})",
                    mode_of_payment=mode_label, paid_amount=amt, reference_no=req_obj.request_no,
                    remarks=f"{req_obj.title} ({mode_label}) — {note}"
                )
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account='Inter-Division Receivable', party_type='Division', party=req_obj.from_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=pay_ledger, debit=amt, credit=Decimal('0.00'), remarks=f"Paid via {mode_label} for {req_obj.from_unit.name}: {req_obj.title}")
                GLEntry.objects.create(company=comp, unit=ho_unit, posting_date=p_date, account=pay_ledger, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=req_obj.from_unit.name, debit=Decimal('0.00'), credit=amt, remarks=f"Paid {req_obj.request_no} ({mode_label}): {req_obj.title}")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account=exp_acc, party_type='Department', party=req_obj.from_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against='Head Office', debit=amt, credit=Decimal('0.00'), remarks=f"{req_obj.title} ({req_obj.request_no})")
                GLEntry.objects.create(company=comp, unit=req_obj.from_unit, posting_date=p_date, account='Inter-Division Payable', party_type='Division', party=ho_unit.name, voucher_type='Request Settlement', voucher_no=req_obj.request_no, against=exp_acc, debit=Decimal('0.00'), credit=amt, remarks=f"Payable to Head Office for {req_obj.request_no}")

        req_obj.status = 'CLOSED'
        req_obj.resolved_by = resolver
        req_obj.resolution_note = note or f"Approved, paid via {mode_label} & closed."
        req_obj.save(update_fields=['status', 'resolved_by', 'resolution_note', 'updated_at'])
        return Response({'id': req_obj.id, 'request_no': req_obj.request_no, 'status': 'CLOSED'})
