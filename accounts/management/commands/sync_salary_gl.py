from django.core.management.base import BaseCommand, CommandError
from django.db import connections

from accounts.models import Company, DepartmentRequest
from accounts.unit_ops_views import sync_salary_request_gl
from backend.tenant_db import ensure_tenant_registered, is_postgres_mode, set_current_tenant_slug


def _sync_active_db(company_id=None):
    requests = DepartmentRequest.objects.filter(
        request_type='SALARY',
        status__in=('COMPLETED_PAID', 'CLOSED'),
    ).select_related('company', 'from_unit').order_by('id')
    if company_id is not None:
        requests = requests.filter(company_id=company_id)

    updated_count = 0
    entry_count = 0
    for salary_request in requests.iterator():
        created = sync_salary_request_gl(salary_request, include_payout=True)
        if created:
            updated_count += 1
            entry_count += created
            if not salary_request.gl_posted:
                salary_request.gl_posted = True
                salary_request.save(update_fields=['gl_posted', 'updated_at'])
    return updated_count, entry_count


class Command(BaseCommand):
    help = 'Backfill missing General Ledger entries for paid Salary Sheets across default and tenant schemas.'

    def add_arguments(self, parser):
        parser.add_argument('--company-id', type=int)

    def handle(self, *args, **options):
        company_id = options.get('company_id')
        if company_id is not None and not Company.objects.using('default').filter(id=company_id).exists():
            raise CommandError(f'Company {company_id} was not found.')

        set_current_tenant_slug(None)
        updated_count, entry_count = _sync_active_db(company_id=company_id)

        companies = Company.objects.using('default').exclude(schema_name__isnull=True).exclude(schema_name='')
        if company_id is not None:
            companies = companies.filter(id=company_id)

        for comp in companies:
            slug = comp.schema_name
            ensure_tenant_registered(slug)
            set_current_tenant_slug(slug)
            if is_postgres_mode():
                with connections['default'].cursor() as cur:
                    cur.execute(f'SET search_path TO "{slug}", public;')
            try:
                u_cnt, e_cnt = _sync_active_db(company_id=comp.id)
                updated_count += u_cnt
                entry_count += e_cnt
            finally:
                if is_postgres_mode():
                    with connections['default'].cursor() as cur:
                        cur.execute('SET search_path TO public;')
                set_current_tenant_slug(None)

        self.stdout.write(self.style.SUCCESS(
            f'Synchronized {updated_count} salary request(s), creating {entry_count} GL row(s).'
        ))
