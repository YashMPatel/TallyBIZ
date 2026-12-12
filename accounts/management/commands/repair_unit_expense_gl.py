from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import Company, CompanyBankAccount, DepartmentRequest, GLEntry


class Command(BaseCommand):
    help = 'Repair Request Settlement GL entries where a Unit Expense was paid from a Unit Bank but credited under HO.'

    def add_arguments(self, parser):
        parser.add_argument('--request-no', required=True)
        parser.add_argument('--company-id', type=int)

    @transaction.atomic
    def handle(self, *args, **options):
        request_no = options['request_no']
        qs = DepartmentRequest.objects.filter(request_no=request_no, request_type='EXPENSE')
        company_id = options.get('company_id')
        if company_id is not None:
            qs = qs.filter(company_id=company_id)
            if not Company.objects.filter(id=company_id).exists():
                raise CommandError(f'Company {company_id} was not found.')
        if qs.count() > 1:
            raise CommandError(f'Multiple requests match {request_no}; pass --company-id.')
        req_obj = qs.select_related('company', 'from_unit').first()
        if not req_obj:
            self.stdout.write(self.style.WARNING(f'No EXPENSE request {request_no} found.'))
            return

        comp = req_obj.company
        unit_bank = None
        for bk in CompanyBankAccount.objects.filter(company=comp, unit=req_obj.from_unit, is_active=True):
            if bk.account_name.lower() in (req_obj.payment_mode or '').lower() or GLEntry.objects.filter(
                company=comp, voucher_type='Request Settlement', voucher_no=request_no,
                account=bk.ledger_name, is_cancelled=False,
            ).exists():
                unit_bank = bk
                break
        if not unit_bank:
            self.stdout.write(self.style.WARNING(f'{request_no} was not settled from a Unit Bank of {req_obj.from_unit.name}.'))
            return

        cancelled = GLEntry.objects.filter(
            company=comp,
            voucher_type='Request Settlement',
            voucher_no=request_no,
            is_cancelled=False,
        ).update(is_cancelled=True)

        amt = Decimal(str(req_obj.amount or 0)).quantize(Decimal('0.01'))
        payee_name = ''
        if isinstance(req_obj.line_items, list) and req_obj.line_items and isinstance(req_obj.line_items[0], dict):
            payee_name = str(req_obj.line_items[0].get('worker_name') or req_obj.line_items[0].get('payee_name') or '').strip()

        GLEntry.objects.create(
            company=comp, unit=req_obj.from_unit, posting_date=req_obj.posting_date,
            account='Unit Operating Expenses', party_type='Payee', party=payee_name or req_obj.from_unit.name,
            voucher_type='Request Settlement', voucher_no=req_obj.request_no,
            against=unit_bank.ledger_name, debit=amt, credit=Decimal('0.00'),
            remarks=f"{req_obj.title} ({req_obj.request_no})"
        )
        GLEntry.objects.create(
            company=comp, unit=req_obj.from_unit, posting_date=req_obj.posting_date,
            account=unit_bank.ledger_name, party_type=None, party=None,
            voucher_type='Request Settlement', voucher_no=req_obj.request_no,
            against='Unit Operating Expenses', debit=Decimal('0.00'), credit=amt,
            remarks=f"Paid {req_obj.request_no} (Bank ({unit_bank.account_name})): {req_obj.title}"
        )

        self.stdout.write(self.style.SUCCESS(
            f'Repaired {request_no}: cancelled {cancelled} old GL rows and posted direct {unit_bank.ledger_name} deduction of {amt}.'
        ))
