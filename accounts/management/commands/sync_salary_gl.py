from django.core.management.base import BaseCommand, CommandError

from accounts.models import Company, DepartmentRequest
from accounts.unit_ops_views import sync_salary_request_gl


class Command(BaseCommand):
    help = 'Backfill missing General Ledger entries for paid Salary Sheets.'

    def add_arguments(self, parser):
        parser.add_argument('--company-id', type=int)

    def handle(self, *args, **options):
        requests = DepartmentRequest.objects.filter(
            request_type='SALARY',
            status__in=('COMPLETED_PAID', 'CLOSED'),
        ).select_related('company', 'from_unit').order_by('id')
        company_id = options.get('company_id')
        if company_id is not None:
            requests = requests.filter(company_id=company_id)
            if not Company.objects.filter(id=company_id).exists():
                raise CommandError(f'Company {company_id} was not found.')

        updated_count = 0
        entry_count = 0
        for salary_request in requests.iterator():
            created = sync_salary_request_gl(salary_request, include_payout=True)
            if created:
                updated_count += 1
                entry_count += created

        self.stdout.write(self.style.SUCCESS(
            f'Synchronized {updated_count} salary request(s), creating {entry_count} GL row(s).'
        ))
