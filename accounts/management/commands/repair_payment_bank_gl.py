from django.core.management.base import BaseCommand
from django.db import connections, transaction

from accounts.models import Company, CompanyBankAccount, GLEntry, PaymentEntry
from accounts.serializers import _post_payment_gl
from backend.tenant_db import (
    cleanup_shared_tables_in_tenant,
    ensure_tenant_registered,
    is_postgres_mode,
    provision_tenant_tables,
    set_current_tenant_slug,
)


def _ensure_tenant_payment_bank_column(slug: str):
    """Ensure accounts_paymententry.bank_account_id exists and no shadowed shared tables exist in tenant schema."""
    if is_postgres_mode():
        cleanup_shared_tables_in_tenant(slug)
        with connections['default'].cursor() as cur:
            cur.execute(
                """
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = %s AND table_name = 'accounts_paymententry';
                """,
                [slug],
            )
            has_table = cur.fetchone() is not None
            if not has_table:
                provision_tenant_tables(slug)
                return
            cur.execute(
                """
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = %s
                  AND table_name = 'accounts_paymententry'
                  AND column_name = 'bank_account_id';
                """,
                [slug],
            )
            if cur.fetchone() is None:
                cur.execute(
                    f'ALTER TABLE "{slug}"."accounts_paymententry" '
                    f'ADD COLUMN IF NOT EXISTS "bank_account_id" bigint NULL;'
                )
                cur.execute(
                    f'CREATE INDEX IF NOT EXISTS "accounts_paymententry_bank_account_id_idx" '
                    f'ON "{slug}"."accounts_paymententry" ("bank_account_id");'
                )
                cur.execute(
                    f'''
                    DO $$
                    BEGIN
                        ALTER TABLE "{slug}"."accounts_paymententry"
                        ADD CONSTRAINT "accounts_paymententry_bank_account_id_fk"
                        FOREIGN KEY ("bank_account_id")
                        REFERENCES "{slug}"."accounts_companybankaccount"("id")
                        DEFERRABLE INITIALLY DEFERRED;
                    EXCEPTION
                        WHEN duplicate_object THEN NULL;
                    END $$;
                    '''
                )
    else:
        provision_tenant_tables(slug)


def _repair_active_db(company_id=None, voucher_no=None, db_alias='default'):
    updated = 0
    with transaction.atomic(using=db_alias):
        qs = PaymentEntry.objects.filter(mode_of_payment__in=['Bank', 'Cheque']).select_related(
            'company', 'unit', 'bank_account'
        )
        if company_id is not None:
            qs = qs.filter(company_id=company_id)
        if voucher_no:
            qs = qs.filter(voucher_no__iexact=voucher_no.strip())

        for pay in qs:
            uses_generic_bank = GLEntry.objects.filter(
                company=pay.company,
                voucher_type='Payment Entry',
                voucher_no=pay.voucher_no,
                account='Bank Account',
                is_cancelled=False,
            ).exists()
            if pay.bank_account_id and not uses_generic_bank:
                continue
            if not pay.bank_account_id and pay.company_id:
                bank_acc = (
                    CompanyBankAccount.objects.filter(
                        company_id=pay.company_id,
                        unit_id=pay.unit_id,
                        is_active=True,
                    ).order_by('id').first()
                    if pay.unit_id else None
                ) or (
                    CompanyBankAccount.objects.filter(
                        company_id=pay.company_id,
                        purpose='SALES_PURCHASE',
                        is_active=True,
                    ).order_by('id').first()
                    or CompanyBankAccount.objects.filter(
                        company_id=pay.company_id,
                        is_active=True,
                    ).order_by('id').first()
                )
                if not bank_acc:
                    continue
                pay.bank_account = bank_acc
                pay.save(update_fields=['bank_account'])
            _post_payment_gl(pay)
            updated += 1
    return updated


class Command(BaseCommand):
    help = 'Ensure tenant schemas have bank_account_id and relink legacy Bank/Cheque PaymentEntry vouchers from generic "Bank Account" to the unit/company CompanyBankAccount.'

    def add_arguments(self, parser):
        parser.add_argument('--company-id', type=int)
        parser.add_argument('--voucher-no', type=str)

    def handle(self, *args, **options):
        company_id = options.get('company_id')
        voucher_no = options.get('voucher_no')

        set_current_tenant_slug(None)
        total_updated = _repair_active_db(company_id=company_id, voucher_no=voucher_no, db_alias='default')

        companies = Company.objects.using('default').exclude(schema_name__isnull=True).exclude(schema_name='')
        if company_id is not None:
            companies = companies.filter(id=company_id)

        for comp in companies:
            slug = comp.schema_name
            _ensure_tenant_payment_bank_column(slug)
            alias = ensure_tenant_registered(slug)
            set_current_tenant_slug(slug)
            if is_postgres_mode():
                with connections['default'].cursor() as cur:
                    cur.execute(f'SET search_path TO "{slug}", public;')
            try:
                total_updated += _repair_active_db(company_id=comp.id, voucher_no=voucher_no, db_alias=alias)
            finally:
                if is_postgres_mode():
                    with connections['default'].cursor() as cur:
                        cur.execute('SET search_path TO public;')
                set_current_tenant_slug(None)

        self.stdout.write(self.style.SUCCESS(f'Repaired {total_updated} PaymentEntry bank GL posting(s).'))
