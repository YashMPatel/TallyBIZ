import os
import threading
from pathlib import Path
from django.conf import settings
from django.db import connections

_local = threading.local()

SHARED_APP_LABELS = {
    'admin',
    'auth',
    'contenttypes',
    'sessions',
    'core_org',
}

SHARED_ACCOUNT_MODELS = {
    'company',
    'userprofile',
}


def set_current_tenant_slug(slug: str | None):
    _local.tenant_slug = slug if slug else None


def get_current_tenant_slug() -> str | None:
    return getattr(_local, 'tenant_slug', None)


def is_postgres_mode() -> bool:
    engine = settings.DATABASES.get('default', {}).get('ENGINE', '')
    return 'postgresql' in engine


def get_tenant_db_path(slug: str) -> Path:
    tenants_dir = Path(settings.BASE_DIR) / 'tenants'
    tenants_dir.mkdir(parents=True, exist_ok=True)
    return tenants_dir / f"{slug}.sqlite3"


def ensure_tenant_registered(slug: str) -> str:
    """
    Ensures the company tenant DB (SQLite file or Postgres schema) is registered
    in Django connections and migrated so all business tables exist independently.
    """
    if not slug:
        return 'default'

    if is_postgres_mode():
        with connections['default'].cursor() as cur:
            cur.execute(f'CREATE SCHEMA IF NOT EXISTS "{slug}";')
        return 'default'

    if slug not in settings.DATABASES:
        db_cfg = dict(settings.DATABASES['default'])
        db_cfg['NAME'] = str(get_tenant_db_path(slug))
        settings.DATABASES[slug] = db_cfg
    return slug


SHARED_TENANT_SHADOW_TABLES = [
    'accounts_userprofile',
    'accounts_company',
    'auth_user_groups',
    'auth_user_user_permissions',
    'auth_group_permissions',
    'auth_user',
    'auth_group',
    'auth_permission',
    'django_admin_log',
    'django_session',
    'django_content_type',
    'django_migrations',
    'core_org_company',
    'core_org_orguserprofile',
    'core_org_usercompanyaccess',
]


def cleanup_shared_tables_in_tenant(slug: str):
    """Re-points shared FKs to public schema and removes any shadowed shared tables from a Postgres tenant schema."""
    if not slug or not is_postgres_mode():
        return
    with connections['default'].cursor() as cur:
        cur.execute('''
            SELECT tc.table_name, tc.constraint_name, kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_col
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
            JOIN information_schema.constraint_column_usage ccu
              ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
            WHERE tc.constraint_type = 'FOREIGN KEY'
              AND tc.table_schema = %s
              AND ccu.table_name IN ('accounts_company', 'accounts_userprofile', 'auth_user', 'django_content_type');
        ''', [slug])
        for tbl, cname, col, ref_tbl, ref_col in cur.fetchall():
            if tbl in SHARED_TENANT_SHADOW_TABLES:
                continue
            cur.execute(f'ALTER TABLE "{slug}"."{tbl}" DROP CONSTRAINT IF EXISTS "{cname}";')
            cur.execute(f'ALTER TABLE "{slug}"."{tbl}" ADD CONSTRAINT "{cname}" FOREIGN KEY ("{col}") REFERENCES public."{ref_tbl}"("{ref_col}") DEFERRABLE INITIALLY DEFERRED;')
        for shared_tbl in SHARED_TENANT_SHADOW_TABLES:
            cur.execute(f'DROP TABLE IF EXISTS "{slug}"."{shared_tbl}" CASCADE;')


def provision_tenant_tables(slug: str):
    """Creates all isolated tables for a newly created or existing company slug."""
    if not slug:
        return
    from django.core.management import call_command
    alias = ensure_tenant_registered(slug)
    if is_postgres_mode():
        with connections['default'].cursor() as cur:
            cur.execute(f'CREATE SCHEMA IF NOT EXISTS "{slug}";')
            cur.execute(
                "SELECT 1 FROM information_schema.tables WHERE table_schema = %s AND table_name = 'accounts_glentry';",
                [slug],
            )
            already_provisioned = cur.fetchone() is not None
        if already_provisioned:
            cleanup_shared_tables_in_tenant(slug)
            return
        with connections['default'].cursor() as cur:
            cur.execute(f'SET search_path TO "{slug}";')
        try:
            call_command('migrate', database='default', verbosity=0, interactive=False)
        finally:
            try:
                cleanup_shared_tables_in_tenant(slug)
            finally:
                with connections['default'].cursor() as cur:
                    cur.execute('SET search_path TO public;')
    else:
        call_command('migrate', database=alias, verbosity=0, interactive=False)


class CompanyTenantRouter:
    """
    Routes shared identity/gateway models to 'default' (public) and company-specific
    business data (selling, buying, stock, manufacturing, accounts ledgers/vouchers)
    to the active company's isolated DB/schema.
    """
    def _is_shared(self, model) -> bool:
        app_label = model._meta.app_label
        if app_label in SHARED_APP_LABELS:
            return True
        if app_label == 'accounts' and model._meta.model_name in SHARED_ACCOUNT_MODELS:
            return True
        return False

    def _target_db(self, model) -> str:
        if self._is_shared(model):
            return 'default'
        slug = get_current_tenant_slug()
        if not slug or is_postgres_mode():
            return 'default'
        return ensure_tenant_registered(slug)

    def db_for_read(self, model, **hints):
        return self._target_db(model)

    def db_for_write(self, model, **hints):
        return self._target_db(model)

    def allow_relation(self, obj1, obj2, **hints):
        return True

    def allow_migrate(self, db, app_label, model_name=None, **hints):
        is_shared = (app_label in SHARED_APP_LABELS) or (
            app_label == 'accounts' and (model_name or '').lower() in SHARED_ACCOUNT_MODELS
        )
        if db == 'default':
            return True
        return not is_shared


class CompanyTenantMiddleware:
    """
    Resolves active company from X-Company-Id / query / user profile and switches
    thread-local DB routing (SQLite file) or PostgreSQL search_path automatically.
    """
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        slug = self._resolve_slug(request)
        set_current_tenant_slug(slug)
        if slug and is_postgres_mode():
            ensure_tenant_registered(slug)
            with connections['default'].cursor() as cur:
                cur.execute(f'SET search_path TO "{slug}", public;')
        try:
            return self.get_response(request)
        finally:
            if is_postgres_mode():
                try:
                    with connections['default'].cursor() as cur:
                        cur.execute('SET search_path TO public;')
                except Exception:
                    pass
            set_current_tenant_slug(None)

    def _resolve_slug(self, request) -> str | None:
        comp_id = (
            request.headers.get('X-Company-Id')
            or request.GET.get('company_id')
        )
        if not comp_id or str(comp_id) in ('undefined', 'null', ''):
            return None
        try:
            from accounts.models import Company
            comp = Company.objects.using('default').filter(id=int(comp_id)).first()
            return comp.schema_name if comp and comp.schema_name else None
        except Exception:
            return None
