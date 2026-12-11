from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q

from accounts.models import Company, DepartmentRequest, GLEntry


class Command(BaseCommand):
    help = 'Cancel the legacy REQ-0001 ₹5,00,000 bank-funding GL rows and reset its salary request.'

    def add_arguments(self, parser):
        parser.add_argument('--request-no', default='REQ-0001')
        parser.add_argument('--company-id', type=int)

    @transaction.atomic
    def handle(self, *args, **options):
        request_no = options['request_no']
        requests = DepartmentRequest.objects.filter(
            request_no=request_no,
            request_type='SALARY',
        )
        company_id = options.get('company_id')
        if company_id is not None:
            requests = requests.filter(company_id=company_id)
            if not Company.objects.filter(id=company_id).exists():
                raise CommandError(f'Company {company_id} was not found.')
        if requests.count() > 1:
            raise CommandError(
                f'Multiple salary requests use {request_no}; provide --company-id.'
            )
        salary_request = requests.select_related('company').first()
        if salary_request is None:
            self.stdout.write(self.style.WARNING(
                f'No Salary Sheet {request_no} found; nothing was changed.'
            ))
            return

        legacy_amount = Decimal('500000.00')
        legacy_rows = GLEntry.objects.filter(
            company=salary_request.company,
            voucher_no=request_no,
            voucher_type='Unit Bank Funding',
            is_cancelled=False,
        ).filter(
            Q(debit=legacy_amount) | Q(credit=legacy_amount),
        ).filter(
            Q(account__icontains='KOTAK Sales & Pur')
            | Q(account__in=('Inter-Division Receivable', 'Inter-Division Payable'))
            | Q(remarks__icontains=f'Payable to HO for {request_no}')
            | Q(remarks__icontains=f'Transferred to KOTAK Sales & Pur for {request_no}')
        )
        cancelled_count = legacy_rows.update(is_cancelled=True)
        cancelled_salary_rows = GLEntry.objects.filter(
            company=salary_request.company,
            voucher_no=request_no,
            voucher_type__in=('Salary Sheet', 'Salary Payout', 'Request Settlement'),
            is_cancelled=False,
        ).update(is_cancelled=True)

        salary_request.status = 'OPEN'
        salary_request.approved_by_name = ''
        salary_request.approved_by_role = ''
        salary_request.reconfirm_note = ''
        salary_request.payment_mode = ''
        salary_request.payment_ref_no = ''
        salary_request.gl_posted = False
        salary_request.resolved_by = ''
        salary_request.resolution_note = ''
        salary_request.save(update_fields=[
            'status', 'approved_by_name', 'approved_by_role', 'reconfirm_note',
            'payment_mode', 'payment_ref_no', 'gl_posted', 'resolved_by',
            'resolution_note', 'updated_at',
        ])

        self.stdout.write(self.style.SUCCESS(
            f'Reset {request_no} to OPEN; cancelled {cancelled_count} matching legacy funding GL row(s) '
            f'and {cancelled_salary_rows} prior salary/settlement GL row(s).'
        ))
