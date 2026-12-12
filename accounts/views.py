import datetime
from decimal import Decimal
from django.db import transaction
from django.db.models import Sum, Q
from django.utils import timezone
from django.contrib.auth import authenticate
from django.contrib.auth.models import User

from backend.permissions import IsCompanyAdmin
from rest_framework import generics, viewsets, status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import AllowAny
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import Company as AccountsCompany, UserProfile
from .models import GLEntry, PaymentEntry, JournalEntry, JournalEntryLine, PaymentInvoiceAllocation, BusinessUnit, DepartmentRequest
from .serializers import PaymentEntrySerializer, JournalEntrySerializer

from selling.models import SalesInvoice, CreditNote
from buying.models import PurchaseInvoice, DebitNote
from stock.models import Item, StockLedgerEntry


def _user_can_access_company(user, comp):
    if not comp:
        return False
    if not user or not getattr(user, 'is_authenticated', False):
        return False
    if user.is_superuser or getattr(comp, 'owner_group_id', None) == user.id:
        return True
    prof = getattr(user, 'profile', None)
    if prof and prof.company_id == comp.id:
        return True
    try:
        from core_org.models import UserCompanyAccess
        return UserCompanyAccess.objects.filter(user=user, company__name__iexact=comp.name).exists()
    except Exception:
        return False


def get_active_company(request):
    from rest_framework.exceptions import PermissionDenied
    req_user = _resolve_gateway_user(request)
    comp_id = (
        request.headers.get('X-Company-Id')
        or request.GET.get('company_id')
        or (getattr(request, 'data', None) and request.data.get('company_id'))
        or (getattr(request, 'data', None) and request.data.get('company'))
    )
    if comp_id and str(comp_id) not in ['undefined', 'null', '']:
        try:
            comp = AccountsCompany.objects.filter(id=int(comp_id)).first()
            if comp:
                if req_user and not _user_can_access_company(req_user, comp):
                    raise PermissionDenied('Access denied: You are not authorized for this company.')
                return comp
        except (ValueError, TypeError):
            pass
    if req_user and hasattr(req_user, 'profile') and req_user.profile.company:
        return req_user.profile.company
    return None




def _resolve_gateway_user(request):
    u = getattr(request, 'user', None)
    if u and getattr(u, 'is_authenticated', False):
        return u
    try:
        from rest_framework_simplejwt.authentication import JWTAuthentication
        auth_res = JWTAuthentication().authenticate(request)
        if auth_res:
            return auth_res[0]
    except Exception:
        pass
    return None



def _get_user_unit_access(request, company):
    from django.contrib.auth import get_user_model
    from .models import UserProfile, ensure_default_units
    if not company:
        return None, True, None
    ensure_default_units(company)
    UserModel = get_user_model()
    target_user = None
    if getattr(request, 'user', None) and request.user.is_authenticated:
        target_user = request.user
    if not target_user or target_user.is_superuser:
        return target_user, True, None
    profile = UserProfile.objects.filter(user=target_user).select_related('assigned_unit').first()
    if profile and profile.assigned_unit and profile.assigned_unit.company_id == company.id and profile.assigned_unit.is_active:
        return target_user, False, profile.assigned_unit
    return target_user, True, None


def resolve_active_unit(request, company, default_unit_type=None):
    from .models import BusinessUnit, ensure_default_units
    if not company:
        return None
    units_map = ensure_default_units(company)
    _, can_view_all, locked_unit = _get_user_unit_access(request, company)
    if not can_view_all and locked_unit:
        return locked_unit

    uid = (
        (isinstance(getattr(request, 'data', None), dict) and (request.data.get('unit_id') or request.data.get('unit')))
        or request.headers.get('X-Unit-Id')
        or request.GET.get('unit_id')
    )
    if uid and str(uid) not in ('all', 'ALL', 'undefined', 'null', ''):
        try:
            u = BusinessUnit.objects.filter(company=company, id=int(uid)).first()
            if u:
                return u
        except (ValueError, TypeError):
            pass
    if default_unit_type and default_unit_type in units_map:
        return units_map[default_unit_type]
    return None


class BusinessUnitListCreateAPIView(APIView):

    def get(self, request):
        from .models import BusinessUnit, ensure_default_units
        company = get_active_company(request)
        if not company:
            return Response([], status=status.HTTP_200_OK)
        ensure_default_units(company)
        units = BusinessUnit.objects.filter(company=company, is_active=True).order_by('id')
        data = [
            {
                'id': u.id,
                'code': u.code,
                'name': u.name,
                'unit_type': u.unit_type,
            }
            for u in units
        ]
        return Response(data, status=status.HTTP_200_OK)

    def post(self, request):
        from .models import BusinessUnit, ensure_default_units
        company = get_active_company(request)
        if not company:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        ensure_default_units(company)
        name = (request.data.get('name') or '').strip()
        if not name:
            return Response({'error': 'Division name is required'}, status=status.HTTP_400_BAD_REQUEST)
        code = (request.data.get('code') or '').strip().upper() or f"UNIT-{BusinessUnit.objects.filter(company=company).count() + 1:02d}"
        if BusinessUnit.objects.filter(company=company, code=code).exists():
            code = f"{code}-{BusinessUnit.objects.filter(company=company).count() + 1}"
        u = BusinessUnit.objects.create(
            company=company,
            code=code,
            name=name,
            unit_type=request.data.get('unit_type') or 'CUSTOM',
            is_active=True,
        )
        return Response({'id': u.id, 'code': u.code, 'name': u.name, 'unit_type': u.unit_type}, status=status.HTTP_201_CREATED)

class AccountsCompanyListView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        req_user = _resolve_gateway_user(request)
        MULTI_COMP_ROLES = {'ADMIN', 'OWNER', 'CA', 'CEO', 'GM', 'HEADOFFICE (CA)', 'HO'}
        if req_user:
            from django.db.models import Q
            prof = getattr(req_user, 'profile', None)
            role_up = str((prof.role if prof else '') or '').strip().upper()
            is_multi = bool(req_user.is_superuser or role_up in MULTI_COMP_ROLES)

            allowed_ids = set()
            allowed_names = set()
            if prof and prof.company_id:
                allowed_ids.add(prof.company_id)
                if getattr(prof.company, 'name', None):
                    allowed_names.add(prof.company.name.strip())

            # Always include any company where user is granted cross-company access (Admin/CA/CEO/GM)
            try:
                from core_org.models import UserCompanyAccess
                for acc in UserCompanyAccess.objects.filter(user=req_user).select_related('company'):
                    acc_role = str(acc.role or '').strip().upper()
                    if (is_multi or acc_role in MULTI_COMP_ROLES) and acc.company and acc.company.name:
                        allowed_names.add(acc.company.name.strip())
            except Exception:
                pass

            q_filter = Q()
            if allowed_ids:
                q_filter |= Q(id__in=allowed_ids)
            for nm in allowed_names:
                q_filter |= Q(name__iexact=nm)
            if allowed_ids or allowed_names:
                companies = AccountsCompany.objects.filter(q_filter).order_by('id')
            else:
                companies = AccountsCompany.objects.none()
        else:
            companies = AccountsCompany.objects.none()
        seen_names = set()
        unique_companies = []
        for c in companies:
            key = (c.name or '').strip().lower()
            if key not in seen_names:
                seen_names.add(key)
                unique_companies.append(c)
        data = [
            {
                'id': c.id,
                'name': c.name,
                'currency': getattr(c, 'default_currency', 'CAD' if 'CAD' in c.name else 'INR'),
                'symbol': getattr(c, 'currency_symbol', '$' if 'CAD' in c.name or 'USD' in c.name else '₹'),
                'currency_symbol': getattr(c, 'currency_symbol', '$' if 'CAD' in c.name or 'USD' in c.name else '₹'),
                'country': getattr(c, 'country', 'India'),
                'business_type': getattr(c, 'business_type', 'HYBRID'),
                'parent_company_id': getattr(c, 'parent_company_id', None),
            }
            for c in unique_companies
        ]
        return Response(data, status=status.HTTP_200_OK)


class AccountsCompanySwitchView(APIView):

    def post(self, request):
        company_id = request.data.get('company_id')
        try:
            company = AccountsCompany.objects.get(id=company_id)
            req_user = _resolve_gateway_user(request)
            if req_user and not req_user.is_superuser:
                prof = UserProfile.objects.filter(user=req_user).first()
                from core_org.models import UserCompanyAccess
                has_uca = UserCompanyAccess.objects.filter(user=req_user, company__name__iexact=company.name).exists()
                if not prof or (prof.company_id != company.id and not has_uca):
                    return Response({'error': 'Access denied: You are not authorized for this company.'}, status=status.HTTP_403_FORBIDDEN)
            if req_user:
                prof = UserProfile.objects.filter(user=req_user).first()
                if prof:
                    prof.company = company
                    # Check company-specific role in UserCompanyAccess so Admin in Company B is never locked by Company A's unit
                    try:
                        from core_org.models import UserCompanyAccess
                        uca = UserCompanyAccess.objects.filter(user=req_user, company__name__iexact=company.name).first()
                        if uca and uca.role == 'ADMIN':
                            prof.role = 'ADMIN'
                            prof.assigned_unit = None
                        elif prof.assigned_unit and prof.assigned_unit.company_id != company.id:
                            prof.assigned_unit = None
                    except Exception:
                        if prof.assigned_unit and prof.assigned_unit.company_id != company.id:
                            prof.assigned_unit = None
                    prof.save()
            sym = getattr(company, 'currency_symbol', '$' if 'CAD' in company.name or 'USD' in company.name else '₹')
            cur = getattr(company, 'default_currency', 'CAD' if 'CAD' in company.name else 'INR')
            return Response({
                'company': {
                    'id': company.id,
                    'name': company.name,
                    'currency': cur,
                    'symbol': sym,
                    'currency_symbol': sym,
                }
            }, status=status.HTTP_200_OK)
        except Exception:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)


def _get_caller_role_upper(request):
    from backend.permissions import jwt_user
    u = jwt_user(request)
    if not u:
        hdr_role = (request.headers.get('X-User-Role') or '').strip().upper().replace(' ', '_')
        return hdr_role or 'ADMIN'
    if u.is_superuser:
        return 'ADMIN'
    prof = UserProfile.objects.filter(user=u).first()
    r = str((prof.role if prof else '') or request.headers.get('X-User-Role') or '').strip().upper().replace(' ', '_')
    return r or 'ADMIN'

class FinancialStatementsAPIView(APIView):
    def get(self, request):
        from .models import BusinessUnit, ensure_default_units
        from stock.models import StockLedgerEntry

        company = get_active_company(request)
        unit_id = request.headers.get('X-Unit-Id') or request.GET.get('unit_id')
        has_unit_filter = bool(unit_id and str(unit_id) not in ('all', 'ALL', 'undefined', 'null', ''))
        if has_unit_filter:
            u_check = BusinessUnit.objects.filter(id=int(unit_id)).first()
            if u_check and u_check.unit_type == 'HO':
                has_unit_filter = False

        # Books show only approved documents; drafts awaiting the checker are not income or GST yet.
        base_sales_qs = SalesInvoice.objects.filter(company=company, status__iexact='Approved').exclude(invoice_number__istartswith='PI-')
        base_pur_qs = PurchaseInvoice.objects.filter(company=company, status__iexact='Approved')
        items_qs = Item.objects.filter(company=company)

        base_gl_entries = GLEntry.objects.filter(is_cancelled=False)
        if company:
            base_gl_entries = base_gl_entries.filter(company=company)

        if has_unit_filter:
            u_int = int(unit_id)
            sales_qs = base_sales_qs.filter(unit_id=u_int)
            pur_qs = base_pur_qs.filter(unit_id=u_int)
            gl_entries = base_gl_entries.filter(unit_id=u_int)
        else:
            sales_qs = base_sales_qs
            pur_qs = base_pur_qs
            gl_entries = base_gl_entries

        # ponytail: returns are netted only when linked to an invoice; unlinked notes need a unit field
        cn_qs = CreditNote.objects.filter(status__iexact='Approved', sales_invoice__in=sales_qs)
        cn = cn_qs.aggregate(n=Sum('net_total'), t=Sum('tax_amount'))
        dn = DebitNote.objects.filter(status__iexact='Approved', purchase_invoice__in=pur_qs).aggregate(n=Sum('net_total'), t=Sum('tax_amount'))
        cn_jw = cn_qs.filter(sales_invoice__invoice_type='JOB_WORK').aggregate(n=Sum('net_total'))['n'] or Decimal('0.00')
        job_work_income = (sales_qs.filter(invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - cn_jw
        regular_sales = (sales_qs.exclude(invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - ((cn['n'] or Decimal('0.00')) - cn_jw)
        ext_sales = regular_sales + job_work_income
        ext_purchases = (pur_qs.aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - (dn['n'] or Decimal('0.00'))

        # Inter-Division Supply Income & Cost (Shown in individual division, eliminated in Consolidated!)
        inter_inc = (gl_entries.filter(account='Inter-Division Supply Income').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')) if has_unit_filter else Decimal('0.00')
        inter_cost = (gl_entries.filter(account='Inter-Division Stock Cost').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')) if has_unit_filter else Decimal('0.00')

        net_sales = ext_sales + inter_inc
        total_purchases = ext_purchases + inter_cost

        output_gst = (sales_qs.aggregate(s=Sum('tax_amount'))['s'] or Decimal('0.00')) - (cn['t'] or Decimal('0.00'))
        input_gst = (pur_qs.aggregate(s=Sum('tax_amount'))['s'] or Decimal('0.00')) - (dn['t'] or Decimal('0.00'))
        net_gst = output_gst - input_gst

        gst_payable = max(net_gst, Decimal('0.00'))
        gst_credit = abs(net_gst) if net_gst < Decimal('0.00') else Decimal('0.00')

        # Closing Stock Valuation
        closing_stock_val = Decimal('0.00')
        for itm in items_qs:
            if has_unit_filter:
                u_qty = StockLedgerEntry.objects.filter(company=company, unit_id=int(unit_id), item=itm).aggregate(q=Sum('actual_qty'))['q'] or Decimal('0.00')
                q = max(Decimal('0.00'), Decimal(str(u_qty)))
            else:
                q = max(Decimal('0.00'), Decimal(str(itm.current_stock or 0)))
            r = Decimal(str(itm.standard_rate or 0))
            closing_stock_val += (q * r)

        gl_cogs_dr = gl_entries.filter(account='Cost of Goods Sold').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
        gl_cogs_cr = gl_entries.filter(account='Cost of Goods Sold').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
        gl_cogs = max(Decimal('0.00'), gl_cogs_dr - gl_cogs_cr)
        if gl_cogs > Decimal('0.00'):
            cogs = gl_cogs
        else:
            cogs = max(Decimal('0.00'), total_purchases - closing_stock_val)

        gross_profit = net_sales - cogs

        # Debtors, Creditors, Inter-Division Balances & Bank from Division-Scoped GL
        debtors_dr = gl_entries.filter(account__icontains='Debtor').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
        debtors_cr = gl_entries.filter(account__icontains='Debtor').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
        debtors = max(Decimal('0.00'), debtors_dr - debtors_cr)

        if has_unit_filter:
            id_rec = (gl_entries.filter(account='Inter-Division Receivable').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')) -                      (gl_entries.filter(account='Inter-Division Receivable').aggregate(s=Sum('credit'))['s'] or Decimal('0.00'))
            debtors += max(Decimal('0.00'), id_rec)

        creditors_cr = gl_entries.filter(account__icontains='Creditor').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
        creditors_dr = gl_entries.filter(account__icontains='Creditor').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
        creditors = max(Decimal('0.00'), creditors_cr - creditors_dr)

        if has_unit_filter:
            id_pay = (gl_entries.filter(account='Inter-Division Payable').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')) -                      (gl_entries.filter(account='Inter-Division Payable').aggregate(s=Sum('debit'))['s'] or Decimal('0.00'))
            creditors += max(Decimal('0.00'), id_pay)

        bank_balance = (gl_entries.filter(account__regex=r'(?i)bank|cash').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')) - \
                       (gl_entries.filter(account__regex=r'(?i)bank|cash').aggregate(s=Sum('credit'))['s'] or Decimal('0.00'))

        fixed_assets = max(Decimal('0.00'), (
            (gl_entries.filter(account__icontains='Fixed Asset').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')) -
            (gl_entries.filter(account__icontains='Fixed Asset').aggregate(s=Sum('credit'))['s'] or Decimal('0.00'))
        ))
        total_assets = bank_balance + fixed_assets + debtors + gst_credit + closing_stock_val
        total_liabilities = total_assets

        symbol = getattr(company, 'currency_symbol', '$' if company and ('CAD' in company.name or 'USD' in company.name) else '₹') if company else '₹'

        adj_qs = gl_entries.filter(account='Freight & Adjustments')
        adj_cr = adj_qs.aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
        adj_dr = adj_qs.aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
        freight_adj = adj_cr - adj_dr

        excluded_accs = {
            'Sales Income', 'Job Work Income', 'Cost of Goods Sold', 'Purchases',
            'Debtors', 'Debtors (Customer Receivables)',
            'Creditors', 'Creditors (Supplier Payables)',
            'Bank Account', 'Cash Account', 'Output GST', 'Input GST',
            'Freight & Adjustments', 'Stock in Hand', 'Inventory', 'Finished Goods Inventory',
            'Raw Material Inventory', 'Scrap Inventory', 'Direct Labour Payable', 'Manufacturing Overheads',
            'Opening Balance Equity', 'Capital Account', 'Fixed Assets (Partner Brought)', 'Unit Petty Cash',
            'Inter-Division Supply Income', 'Inter-Division Stock Cost',
            'Inter-Division Receivable', 'Inter-Division Payable'
        }
        other_exp_qs = (
            gl_entries.exclude(account__in=excluded_accs)
            .exclude(account__regex=r'(?i)^(bank|cash|debtors|creditors|output gst|input gst|sales income|job work income|cost of goods|inter-division|partner capital|loan payable|fixed asset|unit petty cash)')
            .values('account')
            .annotate(dr=Sum('debit'), cr=Sum('credit'))
        )
        other_expenses = []
        other_exp_total = Decimal('0.00')
        for row in other_exp_qs:
            net_exp = (row['dr'] or Decimal('0.00')) - (row['cr'] or Decimal('0.00'))
            if net_exp != Decimal('0.00'):
                other_expenses.append({'account': row['account'], 'amount': float(net_exp)})
                other_exp_total += net_exp
        net_profit_val = gross_profit + freight_adj - other_exp_total

        unit_bifurcation = []
        if company:
            ensure_default_units(company)
            for u in BusinessUnit.objects.filter(company=company, is_active=True).order_by('id'):
                u_gl = base_gl_entries.filter(unit=u)
                u_cn = CreditNote.objects.filter(status__iexact='Approved', sales_invoice__in=base_sales_qs.filter(unit=u))
                u_cn_jw = u_cn.filter(sales_invoice__invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')
                u_cn_goods = u_cn.exclude(sales_invoice__invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')
                u_goods_sales = (base_sales_qs.filter(unit=u).exclude(invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - u_cn_goods
                u_job_work = (base_sales_qs.filter(unit=u, invoice_type='JOB_WORK').aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - u_cn_jw
                u_ext_sales = u_goods_sales + u_job_work
                u_inter_inc = u_gl.filter(account='Inter-Division Supply Income').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
                u_sales = u_ext_sales + u_inter_inc

                u_ext_pur = (base_pur_qs.filter(unit=u).aggregate(s=Sum('net_total'))['s'] or Decimal('0.00')) - (DebitNote.objects.filter(status__iexact='Approved', purchase_invoice__in=base_pur_qs.filter(unit=u)).aggregate(s=Sum('net_total'))['s'] or Decimal('0.00'))
                u_inter_cost = u_gl.filter(account='Inter-Division Stock Cost').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
                u_pur = u_ext_pur + u_inter_cost

                u_stock_val = Decimal('0.00')
                for itm in items_qs:
                    uq = StockLedgerEntry.objects.filter(company=company, unit=u, item=itm).aggregate(q=Sum('actual_qty'))['q'] or Decimal('0.00')
                    if uq > 0:
                        u_stock_val += uq * Decimal(str(itm.standard_rate or 0))
                u_gl_cogs_dr = u_gl.filter(account='Cost of Goods Sold').aggregate(s=Sum('debit'))['s'] or Decimal('0.00')
                u_gl_cogs_cr = u_gl.filter(account='Cost of Goods Sold').aggregate(s=Sum('credit'))['s'] or Decimal('0.00')
                u_gl_cogs = max(Decimal('0.00'), u_gl_cogs_dr - u_gl_cogs_cr)
                if u_gl_cogs > Decimal('0.00'):
                    u_cogs = u_gl_cogs
                elif u_sales <= Decimal('0.00'):
                    u_cogs = Decimal('0.00')
                else:
                    u_cogs = max(Decimal('0.00'), u_pur - u_stock_val)
                u_gp = u_sales - u_cogs
                u_adj_qs = u_gl.filter(account='Freight & Adjustments')
                u_adj = (u_adj_qs.aggregate(s=Sum('credit'))['s'] or Decimal('0.00')) - (u_adj_qs.aggregate(s=Sum('debit'))['s'] or Decimal('0.00'))
                u_exp_qs = (
                    u_gl.exclude(account__in=excluded_accs)
                    .exclude(account__regex=r'(?i)^(bank|cash|debtors|creditors|output gst|input gst|sales income|job work income|cost of goods|inter-division|partner capital|loan payable|fixed asset|unit petty cash)')
                    .values('account')
                    .annotate(dr=Sum('debit'), cr=Sum('credit'))
                )
                u_exp_list = []
                u_exp_tot = Decimal('0.00')
                for row in u_exp_qs:
                    ne = (row['dr'] or Decimal('0.00')) - (row['cr'] or Decimal('0.00'))
                    if ne != Decimal('0.00'):
                        u_exp_list.append({'account': row['account'], 'amount': float(ne)})
                        u_exp_tot += ne
                u_np = u_gp + u_adj - u_exp_tot
                unit_bifurcation.append({
                    'unit_id': u.id,
                    'code': u.code,
                    'name': u.name,
                    'unit_type': u.unit_type,
                    'sales': float(u_goods_sales + u_inter_inc),
                    'job_work': float(u_job_work),
                    'total_revenue': float(u_sales),
                    'purchases': float(u_pur),
                    'closing_stock': float(u_stock_val),
                    'cogs': float(u_cogs),
                    'gross_profit': float(u_gp),
                    'other_expenses': u_exp_list,
                    'other_expenses_total': float(u_exp_tot),
                    'net_profit': float(u_np),
                })

        return Response({
            "currency_symbol": symbol,
            "business_type": getattr(company, 'business_type', 'HYBRID') if company else 'HYBRID',
            "income": {
                "sales": float(regular_sales + inter_inc),
                "job_work": float(job_work_income),
                "freight_adjustments": float(freight_adj),
                "total_income": float(net_sales + freight_adj),
            },
            "expense": {
                "purchases": float(cogs),
                "other_expenses": other_expenses,
                "other_expenses_total": float(other_exp_total),
                "total_expense": float(cogs + other_exp_total),
            },
            "profit": {
                "gross_profit": float(gross_profit),
                "freight_adjustments": float(freight_adj),
                "other_expenses_total": float(other_exp_total),
                "net_profit": float(net_profit_val),
            },
            "gst": {
                "input_itc": float(input_gst),
                "output_liability": float(output_gst),
                "net_payable": float(net_gst),
            },
            "hide_capital_assets": _get_caller_role_upper(request) not in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA'),
            "balance_sheet": {
                "assets": {
                    "bank_cash": float(bank_balance),
                    "fixed_assets": 0.0 if _get_caller_role_upper(request) not in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA') else float(fixed_assets),
                    "debtors_receivable": float(debtors),
                    "gst_credit": float(gst_credit),
                    "closing_stock": float(closing_stock_val),
                    "total_assets": float(total_assets - fixed_assets) if _get_caller_role_upper(request) not in ('ADMIN', 'OWNER', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA') else float(total_assets),
                },
                "liabilities": {
                    "creditors_payable": float(creditors),
                    "gst_payable": float(gst_payable),
                    "total_liabilities": float(total_liabilities),
                },
            },
            "unit_bifurcation": unit_bifurcation,
            "job_work_register": [
                {
                    "id": jw.id,
                    "invoice_number": jw.invoice_number,
                    "posting_date": str(jw.posting_date),
                    "party_challan_no": getattr(jw, "party_challan_no", "") or "-",
                    "customer_name": jw.customer_name,
                    "unit_name": jw.unit.name if getattr(jw, "unit", None) else "Trading Division",
                    "sac_code": (jw.items.first().hsn_code if jw.items.exists() and jw.items.first().hsn_code else "9988"),
                    "service_desc": ", ".join([f"{it.item.item_name} ({it.quantity})" for it in jw.items.all()]) or "Job Work Processing",
                    "net_total": float(jw.net_total or 0),
                    "tax_amount": float(jw.tax_amount or 0),
                    "grand_total": float(jw.grand_total or 0),
                    "status": jw.status,
                }
                for jw in sales_qs.filter(invoice_type='JOB_WORK').order_by('-posting_date', '-id')
            ],
        })

class GeneralLedgerAPIView(APIView):
    def get(self, request):
        company = get_active_company(request)
        party = request.GET.get('party')
        account = request.GET.get('account')
        unit_id = request.GET.get('unit_id')
        from_date = request.GET.get('from_date')
        to_date = request.GET.get('to_date')

        for d in (from_date, to_date):
            if d:
                try:
                    datetime.date.fromisoformat(d)
                except ValueError:
                    return Response({'error': f'Invalid date: {d}'}, status=status.HTTP_400_BAD_REQUEST)
        filters = {'is_cancelled': False}
        if party and party != 'all':
            party_filter = party
        else:
            party_filter = None
        if from_date:
            filters['posting_date__gte'] = from_date
        if to_date:
            filters['posting_date__lte'] = to_date
        ho_unit_filter = None
        if unit_id and str(unit_id) not in ('all', 'ALL', 'undefined', 'null', ''):
            u_obj = BusinessUnit.objects.filter(id=int(unit_id)).first()
            if u_obj and u_obj.unit_type != 'HO':
                filters['unit_id'] = int(unit_id)

        entries = GLEntry.objects.filter(**filters).select_related('unit')
        if company:
            entries = entries.filter(company=company)
        if party_filter:
            matched_division_unit = None
            if not account or account == 'all':
                unit_qs = BusinessUnit.objects.filter(
                    name__iexact=party_filter,
                    is_active=True,
                )
                if company:
                    unit_qs = unit_qs.filter(company=company)
                matched_division_unit = unit_qs.first()
            if matched_division_unit:
                direct_party_qs = entries.filter(party__iexact=party_filter)
                existing_pairs = set(direct_party_qs.values_list('voucher_type', 'voucher_no'))
                bank_cash_account_q = (
                    Q(account__istartswith='bank')
                    | Q(account__istartswith='cash')
                    | Q(account__iexact='unit petty cash')
                )
                bank_cash_outflow_q = (
                    Q(
                        credit__gt=0,
                        voucher_type__in=[
                            'Request Settlement',
                            'Salary Payout',
                            'Counter Receipt',
                            'Payment Entry',
                            'Asset Purchase',
                            'Bank Cash Withdrawal',
                            'Cash Deposit to Bank',
                        ],
                    )
                    & bank_cash_account_q
                )
                bank_cash_inflow_q = (
                    Q(
                        debit__gt=0,
                        voucher_type__in=[
                            'Payment Entry',
                            'Cash Received Voucher',
                            'Bank Cash Withdrawal',
                            'Cash Deposit to Bank',
                        ],
                    )
                    & bank_cash_account_q
                )
                unit_pay_qs = entries.filter(unit=matched_division_unit).filter(
                    bank_cash_outflow_q | bank_cash_inflow_q
                )
                if existing_pairs:
                    dup_q = Q()
                    for vt, vn in existing_pairs:
                        dup_q |= Q(voucher_type=vt, voucher_no=vn)
                    unit_pay_qs = unit_pay_qs.exclude(dup_q)
                entries = entries.filter(
                    Q(id__in=direct_party_qs.values('id')) | Q(id__in=unit_pay_qs.values('id'))
                )
            else:
                entries = entries.filter(party__iexact=party_filter)
        if ho_unit_filter is not None:
            entries = entries.filter(
                Q(unit_id=ho_unit_filter) |
                Q(voucher_type__in=['Counter Receipt', 'Cash Received Voucher'])
            )

        # Exact account drill-down: never allow names such as
        # "Bank - KOTAK Sales & Pur" to match a Sales Income ledger.
        if account and account != 'all':
            account_clean = str(account).strip()
            exact_accounts = [account_clean]
            acc_lower = account_clean.lower()
            if acc_lower == 'sales income':
                exact_accounts.append('Sales Income (Taxable)')
                exact_accounts.append('Job Work Income')
            elif acc_lower == 'purchases':
                exact_accounts.append('Purchases (Taxable)')
            account_query = Q()
            for exact_account in exact_accounts:
                account_query |= Q(account__iexact=exact_account)
            entries = entries.filter(account_query)

        entries = list(entries.order_by('posting_date', 'id'))

        # Prefetch document breakdowns and settlement statuses in bulk for single-line GL reporting.
        sales_by_no = {}
        purch_by_no = {}
        cn_by_no = {}
        dn_by_no = {}
        salary_line_by_key = {}
        salary_paid_keys = set()
        alloc_paid_sales = {}
        alloc_paid_purch = {}
        pay_by_ref = {}

        if company:
            for inv in SalesInvoice.objects.filter(company=company).prefetch_related('items'):
                disc = sum((Decimal(str(it.discount_amount or 0)) for it in inv.items.all()), Decimal('0.00'))
                sales_by_no[str(inv.invoice_number or '').strip().lower()] = {
                    'id': inv.id,
                    'net_total': Decimal(str(inv.net_total or 0)),
                    'tax_amount': Decimal(str(inv.tax_amount or 0)),
                    'grand_total': Decimal(str(inv.grand_total or 0)),
                    'adjustment': Decimal(str(getattr(inv, 'adjustment', 0) or 0)),
                    'discount_total': disc,
                }
            for bill in PurchaseInvoice.objects.filter(company=company).prefetch_related('items'):
                disc = sum((Decimal(str(it.discount_amount or 0)) for it in bill.items.all()), Decimal('0.00'))
                purch_by_no[str(bill.bill_number or '').strip().lower()] = {
                    'id': bill.id,
                    'net_total': Decimal(str(bill.net_total or 0)),
                    'tax_amount': Decimal(str(bill.tax_amount or 0)),
                    'grand_total': Decimal(str(bill.grand_total or 0)),
                    'discount_total': disc,
                }
            for cn in CreditNote.objects.filter(company=company):
                cn_by_no[str(cn.credit_note_number or '').strip().lower()] = {
                    'net_total': Decimal(str(cn.net_total or 0)),
                    'tax_amount': Decimal(str(cn.tax_amount or 0)),
                    'grand_total': Decimal(str(cn.grand_total or 0)),
                }
            for dn in DebitNote.objects.filter(company=company):
                dn_by_no[str(dn.debit_note_number or '').strip().lower()] = {
                    'net_total': Decimal(str(dn.net_total or 0)),
                    'tax_amount': Decimal(str(dn.tax_amount or 0)),
                    'grand_total': Decimal(str(dn.grand_total or 0)),
                }
            for row in PaymentInvoiceAllocation.objects.filter(payment__company=company).values(
                'invoice_type', 'invoice_id'
            ).annotate(paid=Sum('allocated_amount')):
                paid_val = Decimal(str(row['paid'] or 0))
                if 'purchase' in str(row['invoice_type'] or '').lower():
                    alloc_paid_purch[row['invoice_id']] = paid_val
                else:
                    alloc_paid_sales[row['invoice_id']] = paid_val
            for p in PaymentEntry.objects.filter(company=company).values('reference_no', 'payment_type').annotate(paid=Sum('paid_amount')):
                ref_k = str(p['reference_no'] or '').strip().lstrip('#').lower()
                if ref_k:
                    pay_by_ref[(p['payment_type'], ref_k)] = Decimal(str(p['paid'] or 0))
            for req in DepartmentRequest.objects.filter(company=company, request_type='SALARY').exclude(status='REJECTED'):
                req_no_k = str(req.request_no or '').strip().lower()
                for li in (req.line_items or []):
                    if not isinstance(li, dict):
                        continue
                    w_name = str(
                        li.get('worker_name') or li.get('employee_name') or
                        li.get('payee_name') or li.get('item_name') or li.get('name') or ''
                    ).strip().lower()
                    if not w_name:
                        continue
                    salary_line_by_key[(req_no_k, w_name)] = (req, li)
                    if li.get('is_paid') or req.status in ('COMPLETED_PAID', 'CLOSED'):
                        salary_paid_keys.add((req_no_k, w_name))
            for vno, p_name in GLEntry.objects.filter(
                company=company, voucher_type='Salary Payout', is_cancelled=False
            ).values_list('voucher_no', 'party'):
                v_k = str(vno or '').strip().lower()
                p_k = str(p_name or '').strip().lower()
                if v_k and p_k:
                    salary_paid_keys.add((v_k, p_k))

        report = []
        running_balance = Decimal('0.00')
        is_filtered = bool(account and account != 'all')
        voucher_totals = {}
        for entry in entries:
            key = (entry.company_id, entry.voucher_type, entry.voucher_no)
            totals = voucher_totals.setdefault(key, {
                'net_amount': Decimal('0.00'),
                'tax_amount': Decimal('0.00'),
                'gross_amount': Decimal('0.00'),
            })
            account_name = str(entry.account or '').strip().lower()
            amount = entry.debit + entry.credit
            if account_name in (
                'sales income', 'sales income (taxable)', 'job work income',
                'purchases', 'purchases (taxable)', 'sales return (taxable)',
                'purchase return (taxable)',
            ):
                totals['net_amount'] += amount
            if account_name in ('output gst', 'input gst'):
                totals['tax_amount'] += amount
            if account_name in ('debtors', 'debtors (customer receivables)', 'creditors', 'creditors (supplier payables)'):
                totals['gross_amount'] += amount

        sym = getattr(company, 'currency_symbol', '₹') or '₹'

        for row in entries:
            net_change = row.debit - row.credit
            if is_filtered:
                credit_account = str(row.account or '').strip().lower()
                if credit_account in ('creditors', 'output gst', 'sales income', 'sales income (taxable)', 'job work income'):
                    running_balance += (row.credit - row.debit)
                else:
                    running_balance += (row.debit - row.credit)
                row_bal = running_balance
            else:
                row_bal = abs(net_change)
            totals = voucher_totals.get((row.company_id, row.voucher_type, row.voucher_no), {
                'net_amount': Decimal('0.00'),
                'tax_amount': Decimal('0.00'),
                'gross_amount': Decimal('0.00'),
            })

            v_type_l = str(row.voucher_type or '').strip().lower()
            v_no_clean = str(row.voucher_no or '').strip().lstrip('#').lower()
            party_clean = str(row.party or '').strip().lower()
            row_gross = totals['gross_amount']
            row_net = totals['net_amount']
            row_tax = totals['tax_amount']
            row_tax_label = 'GST' if row_tax > 0 else ''
            row_deduction = Decimal('0.00')
            ded_parts = []
            pay_status = 'POSTED'

            if v_type_l == 'sales invoice' and v_no_clean in sales_by_no:
                doc = sales_by_no[v_no_clean]
                disc = doc['discount_total']
                neg_adj = abs(doc['adjustment']) if doc['adjustment'] < 0 else Decimal('0.00')
                row_gross = doc['net_total'] + disc
                row_tax = doc['tax_amount']
                row_tax_label = 'GST' if row_tax > 0 else ''
                row_deduction = disc + neg_adj
                row_net = doc['grand_total']
                if disc > 0:
                    ded_parts.append(f"Disc {sym}{disc:,.2f}")
                if neg_adj > 0:
                    ded_parts.append(f"Adj -{sym}{neg_adj:,.2f}")
                paid_amt = max(
                    alloc_paid_sales.get(doc['id'], Decimal('0.00')),
                    pay_by_ref.get(('Receive', v_no_clean), Decimal('0.00')),
                )
                if doc['grand_total'] > 0:
                    if paid_amt >= doc['grand_total'] - Decimal('0.01'):
                        pay_status = 'PAID'
                    elif paid_amt > Decimal('0.01'):
                        pay_status = 'PARTIAL'
                    else:
                        pay_status = 'UNPAID'
            elif v_type_l == 'purchase invoice' and v_no_clean in purch_by_no:
                doc = purch_by_no[v_no_clean]
                disc = doc['discount_total']
                row_gross = doc['net_total'] + disc
                row_tax = doc['tax_amount']
                row_tax_label = 'GST' if row_tax > 0 else ''
                row_deduction = disc
                row_net = doc['grand_total']
                if disc > 0:
                    ded_parts.append(f"Disc {sym}{disc:,.2f}")
                paid_amt = max(
                    alloc_paid_purch.get(doc['id'], Decimal('0.00')),
                    pay_by_ref.get(('Pay', v_no_clean), Decimal('0.00')),
                )
                if doc['grand_total'] > 0:
                    if paid_amt >= doc['grand_total'] - Decimal('0.01'):
                        pay_status = 'PAID'
                    elif paid_amt > Decimal('0.01'):
                        pay_status = 'PARTIAL'
                    else:
                        pay_status = 'UNPAID'
            elif 'credit note' in v_type_l and v_no_clean in cn_by_no:
                doc = cn_by_no[v_no_clean]
                row_gross = doc['net_total']
                row_tax = doc['tax_amount']
                row_tax_label = 'GST' if row_tax > 0 else ''
                row_net = doc['grand_total']
                pay_status = 'CREDITED'
            elif 'debit note' in v_type_l and v_no_clean in dn_by_no:
                doc = dn_by_no[v_no_clean]
                row_gross = doc['net_total']
                row_tax = doc['tax_amount']
                row_tax_label = 'GST' if row_tax > 0 else ''
                row_net = doc['grand_total']
                pay_status = 'DEBITED'
            elif 'salary' in v_type_l:
                if (v_no_clean, party_clean) in salary_line_by_key:
                    _req, li = salary_line_by_key[(v_no_clean, party_clean)]
                    pf = Decimal(str(li.get('pf') or li.get('pf_deduction') or 0)).quantize(Decimal('0.01'))
                    pt = Decimal(str(li.get('pt') or li.get('pt_deduction') or 0)).quantize(Decimal('0.01'))
                    esi = Decimal(str(li.get('esi') or li.get('esi_deduction') or 0)).quantize(Decimal('0.01'))
                    adv = Decimal(str(li.get('advance_deduction') or 0)).quantize(Decimal('0.01'))
                    oth = Decimal(str(li.get('other_deductions') or 0)).quantize(Decimal('0.01'))
                    net_sal = Decimal(str(li.get('amount') or li.get('net_amount') or li.get('net_salary') or 0)).quantize(Decimal('0.01'))
                    gross_sal = Decimal(str(li.get('gross_amount') or li.get('gross_salary') or 0)).quantize(Decimal('0.01'))
                    if gross_sal <= 0:
                        gross_sal = net_sal + pf + pt + esi + adv + oth
                    d1_lbl = str(li.get('ded1_label') or 'PF')
                    d2_lbl = str(li.get('ded2_label') or 'PT')
                    d3_lbl = str(li.get('ded3_label') or 'ESI')
                    row_gross = gross_sal
                    row_tax = pt
                    row_tax_label = d2_lbl if pt > 0 else ''
                    row_deduction = pf + esi + adv + oth
                    row_net = net_sal
                    if pf > 0:
                        ded_parts.append(f"{d1_lbl} {sym}{pf:,.2f}")
                    if esi > 0:
                        ded_parts.append(f"{d3_lbl} {sym}{esi:,.2f}")
                    if adv > 0:
                        ded_parts.append(f"Adv {sym}{adv:,.2f}")
                    if oth > 0:
                        ded_parts.append(f"Other {sym}{oth:,.2f}")
                    pay_status = 'PAID' if (v_no_clean, party_clean) in salary_paid_keys else 'UNPAID'
                elif v_type_l == 'salary payout':
                    pay_status = 'PAID'
            elif 'bank cash withdrawal' in v_type_l or 'cash deposit to bank' in v_type_l:
                amt = row.debit + row.credit
                row_gross = amt
                row_net = amt
                pay_status = 'CONTRA'
            elif (
                'payment entry' in v_type_l
                or 'counter receipt' in v_type_l
                or 'cash received' in v_type_l
                or 'request settlement' in v_type_l
                or 'asset purchase' in v_type_l
            ):
                amt = row.debit + row.credit
                row_gross = amt
                row_net = amt
                pay_status = 'PAID'
            else:
                if row_gross <= 0:
                    row_gross = row_net + row_tax if (row_net + row_tax) > 0 else (row.debit + row.credit)

            report.append({
                'id': row.id,
                'posting_date': row.posting_date,
                'account': row.account,
                'party_type': row.party_type,
                'party': row.party,
                'voucher_type': row.voucher_type,
                'voucher_no': row.voucher_no,
                'against': row.against,
                'remarks': row.remarks,
                'unit_id': row.unit_id,
                'unit_name': row.unit.name if getattr(row, 'unit', None) else 'Unassigned',
                'division_name': row.unit.name if getattr(row, 'unit', None) else 'Unassigned',
                'net_amount': float(row_net),
                'tax_amount': float(row_tax),
                'tax_label': row_tax_label,
                'gross_amount': float(row_gross),
                'deduction_amount': float(row_deduction),
                'deduction_details': ' • '.join(ded_parts),
                'payment_status': pay_status,
                'debit': float(row.debit),
                'credit': float(row.credit),
                'balance': float(row_bal)
            })

        return Response(report)


class DashboardSummaryAPIView(APIView):
    def get(self, request):
        company = get_active_company(request)
        try:
            sales_qs = SalesInvoice.objects.filter(company=company)
            pur_qs = PurchaseInvoice.objects.filter(company=company)
            active_u = resolve_active_unit(request, company)
            if active_u and active_u.unit_type != 'HO':
                sales_qs = sales_qs.filter(unit=active_u)
                pur_qs = pur_qs.filter(unit=active_u)

            total_sales = sales_qs.aggregate(total=Sum('grand_total'))['total'] or Decimal('0.00')
            total_purchases = pur_qs.aggregate(total=Sum('grand_total'))['total'] or Decimal('0.00')
        except Exception:
            total_sales = Decimal('0.00')
            total_purchases = Decimal('0.00')

        try:
            bank_entries = GLEntry.objects.filter(account__regex=r'(?i)bank|cash', is_cancelled=False)
            if company:
                bank_entries = bank_entries.filter(company=company)
            active_u = resolve_active_unit(request, company)
            if active_u and active_u.unit_type != 'HO':
                bank_entries = bank_entries.filter(unit=active_u)
            bank_debit = bank_entries.aggregate(total=Sum('debit'))['total'] or 0
            bank_credit = bank_entries.aggregate(total=Sum('credit'))['total'] or 0
            bank_balance = float(bank_debit) - float(bank_credit)
        except Exception:
            bank_balance = 0.0

        currency = getattr(company, 'default_currency', 'CAD' if company and 'CAD' in company.name else 'INR') if company else 'INR'
        symbol = getattr(company, 'currency_symbol', '$' if company and ('CAD' in company.name or 'USD' in company.name) else '₹') if company else '₹'

        caller_r = _get_caller_role_upper(request)
        hide_bank = caller_r in ('SALES_USER', 'SALES_&_PURCHASE_DEPT', 'SALES_PURCHASE', 'FACTORY', 'FACTORY_/_PRODUCTION_UNIT', 'STAFF')
        return Response({
            "total_sales": float(total_sales),
            "total_purchases": float(total_purchases),
            "bank_balance": 0.0 if hide_bank else bank_balance,
            "hide_bank_balance": hide_bank,
            "currency": currency,
            "currency_symbol": symbol,
            "company_name": company.name if company else ""
        })


class GSTReturnSummaryAPIView(APIView):
    def get(self, request):
        import re as _re
        from buying.models import DebitNote
        from selling.models import CreditNote

        company = get_active_company(request)
        symbol = getattr(company, 'currency_symbol', '₹') if company else '₹'

        def extract_state_code(gstin_val, state_val=''):
            g = str(gstin_val or '').strip()
            if len(g) >= 2 and g[:2].isdigit():
                return g[:2]
            m = _re.search(r'\((\d{2})\)', str(state_val or ''))
            if m:
                return m.group(1)
            return ''

        comp_state_code = extract_state_code(
            getattr(company, 'gstin', '') or getattr(company, 'tax_id', ''),
            getattr(company, 'state', '')
        )

        def split_tax(tax_amt, party_gstin):
            p_code = extract_state_code(party_gstin)
            is_inter = bool(comp_state_code and p_code and comp_state_code != p_code)
            if is_inter:
                return Decimal('0.00'), Decimal('0.00'), tax_amt, 'Inter-State (IGST)'
            half = (tax_amt / Decimal('2.00')).quantize(Decimal('0.01'))
            other_half = tax_amt - half
            return half, other_half, Decimal('0.00'), 'Intra-State (CGST+SGST)'

        def ensure_month(mmap, m_str):
            if m_str not in mmap:
                mmap[m_str] = {
                    'month': m_str,
                    'gross_sales': Decimal('0.00'),
                    'credit_notes_taxable': Decimal('0.00'),
                    'sales': Decimal('0.00'),
                    'output_cgst': Decimal('0.00'),
                    'output_sgst': Decimal('0.00'),
                    'output_igst': Decimal('0.00'),
                    'output_gst': Decimal('0.00'),
                    'gross_purchases': Decimal('0.00'),
                    'debit_notes_taxable': Decimal('0.00'),
                    'purchases': Decimal('0.00'),
                    'input_cgst': Decimal('0.00'),
                    'input_sgst': Decimal('0.00'),
                    'input_igst': Decimal('0.00'),
                    'input_gst': Decimal('0.00'),
                    'b2b_invoices': [],
                    'b2c_invoices': [],
                    'purchase_bills': [],
                    'credit_notes': [],
                    'debit_notes': [],
                    'hsn_map': {},
                }
            return mmap[m_str]

        summary_map = {}

        # 1. Sales Invoices (GSTR-1 Outward Supplies)
        s_qs = (
            SalesInvoice.objects.filter(company=company)
            .filter(status__iexact='Approved')
            .select_related('customer')
            .prefetch_related('items__item')
            .order_by('-posting_date', '-id')
        )
        for inv in s_qs:
            p_date = getattr(inv, 'posting_date', None)
            if not p_date:
                continue
            m_str = str(p_date)[:7]
            bucket = ensure_month(summary_map, m_str)

            taxable = Decimal(str(inv.net_total or 0))
            tax_amt = Decimal(str(inv.tax_amount or 0))
            grand = Decimal(str(inv.grand_total or (taxable + tax_amt)))
            cust_gstin = (getattr(inv.customer, 'gstin', '') or '').strip() if inv.customer else ''
            cgst, sgst, igst, pos_type = split_tax(tax_amt, cust_gstin)

            bucket['gross_sales'] += taxable
            bucket['sales'] += taxable
            bucket['output_cgst'] += cgst
            bucket['output_sgst'] += sgst
            bucket['output_igst'] += igst
            bucket['output_gst'] += tax_amt

            inv_row = {
                'id': inv.id,
                'invoice_number': inv.invoice_number,
                'posting_date': str(p_date),
                'customer_name': inv.customer_name,
                'gstin': cust_gstin or 'Unregistered',
                'supply_type': 'B2B' if len(cust_gstin) >= 15 else 'B2C',
                'place_of_supply': pos_type,
                'tax_rate': float(inv.tax_rate or 0),
                'taxable_value': float(taxable),
                'cgst': float(cgst),
                'sgst': float(sgst),
                'igst': float(igst),
                'total_tax': float(tax_amt),
                'grand_total': float(grand),
                'status': inv.status,
            }
            if len(cust_gstin) >= 15:
                bucket['b2b_invoices'].append(inv_row)
            else:
                bucket['b2c_invoices'].append(inv_row)

            # GSTR-1 Table 12 HSN Summary from line items
            is_inter = igst > Decimal('0.00')
            for line in inv.items.all():
                itm = line.item
                hsn = (line.hsn_code or getattr(itm, 'hsn_code', '') or '').strip()
                if not hsn and line.description:
                    hm = _re.search(r'HSN[:\s-]*([A-Za-z0-9]+)', line.description, _re.I)
                    if hm:
                        hsn = hm.group(1)
                if not hsn:
                    hsn = getattr(itm, 'item_code', 'N/A') or 'N/A'
                rate_pct = Decimal(str(inv.tax_rate if inv.tax_rate is not None else (getattr(itm, 'gst_rate', None) or 0)))
                line_val = Decimal(str(line.amount or 0))
                line_qty = Decimal(str(line.quantity or 0))
                line_tax = (line_val * rate_pct / Decimal('100.00')).quantize(Decimal('0.01'))
                l_igst = line_tax if is_inter else Decimal('0.00')
                l_cgst = Decimal('0.00') if is_inter else (line_tax / Decimal('2.00')).quantize(Decimal('0.01'))
                l_sgst = Decimal('0.00') if is_inter else (line_tax - l_cgst)

                h_key = f"{hsn}::{float(rate_pct)}"
                if h_key not in bucket['hsn_map']:
                    bucket['hsn_map'][h_key] = {
                        'hsn_code': hsn,
                        'description': getattr(itm, 'item_name', '') or line.description or hsn,
                        'uqc': getattr(itm, 'unit', 'NOS') or 'NOS',
                        'gst_rate': float(rate_pct),
                        'total_qty': Decimal('0.00'),
                        'taxable_value': Decimal('0.00'),
                        'cgst': Decimal('0.00'),
                        'sgst': Decimal('0.00'),
                        'igst': Decimal('0.00'),
                        'total_tax': Decimal('0.00'),
                        'total_value': Decimal('0.00'),
                    }
                hrec = bucket['hsn_map'][h_key]
                hrec['total_qty'] += line_qty
                hrec['taxable_value'] += line_val
                hrec['cgst'] += l_cgst
                hrec['sgst'] += l_sgst
                hrec['igst'] += l_igst
                hrec['total_tax'] += line_tax
                hrec['total_value'] += (line_val + line_tax)

        # 2. Credit Notes (Reduces Outward Sales & Output GST)
        for cn in CreditNote.objects.filter(company=company).filter(status__iexact='Approved').select_related('customer'):
            p_date = getattr(cn, 'posting_date', None)
            if not p_date:
                continue
            m_str = str(p_date)[:7]
            bucket = ensure_month(summary_map, m_str)
            taxable = Decimal(str(cn.net_total or 0))
            tax_amt = Decimal(str(cn.tax_amount or 0))
            cust_gstin = (getattr(cn.customer, 'gstin', '') or '').strip() if cn.customer else ''
            cgst, sgst, igst, _ = split_tax(tax_amt, cust_gstin)

            bucket['credit_notes_taxable'] += taxable
            bucket['sales'] -= taxable
            bucket['output_cgst'] -= cgst
            bucket['output_sgst'] -= sgst
            bucket['output_igst'] -= igst
            bucket['output_gst'] -= tax_amt
            bucket['credit_notes'].append({
                'id': cn.id,
                'credit_note_number': cn.credit_note_number,
                'posting_date': str(p_date),
                'customer_name': cn.customer_name,
                'gstin': cust_gstin or 'Unregistered',
                'taxable_value': float(taxable),
                'total_tax': float(tax_amt),
                'grand_total': float(cn.grand_total or (taxable + tax_amt)),
                'status': cn.status,
            })

        # 3. Purchase Invoices (GSTR-2B / 3B Eligible ITC)
        p_qs = (
            PurchaseInvoice.objects.filter(company=company)
            .filter(status__iexact='Approved')
            .select_related('supplier')
            .order_by('-posting_date', '-id')
        )
        for pur in p_qs:
            p_date = getattr(pur, 'posting_date', None)
            if not p_date:
                continue
            m_str = str(p_date)[:7]
            bucket = ensure_month(summary_map, m_str)

            taxable = Decimal(str(pur.net_total or 0))
            tax_amt = Decimal(str(pur.tax_amount or 0))
            grand = Decimal(str(pur.grand_total or (taxable + tax_amt)))
            supp_gstin = (getattr(pur.supplier, 'gstin', '') or '').strip() if pur.supplier else ''
            cgst, sgst, igst, pos_type = split_tax(tax_amt, supp_gstin)

            bucket['gross_purchases'] += taxable
            bucket['purchases'] += taxable
            bucket['input_cgst'] += cgst
            bucket['input_sgst'] += sgst
            bucket['input_igst'] += igst
            bucket['input_gst'] += tax_amt

            bucket['purchase_bills'].append({
                'id': pur.id,
                'bill_number': pur.bill_number,
                'posting_date': str(p_date),
                'supplier_name': pur.supplier_name,
                'gstin': supp_gstin or 'Unregistered',
                'place_of_supply': pos_type,
                'tax_rate': float(pur.tax_rate or 0),
                'taxable_value': float(taxable),
                'cgst': float(cgst),
                'sgst': float(sgst),
                'igst': float(igst),
                'total_tax': float(tax_amt),
                'grand_total': float(grand),
                'status': pur.status,
            })

        # 4. Debit Notes (Reduces Inward Purchases & ITC)
        for dn in DebitNote.objects.filter(company=company).filter(status__iexact='Approved').select_related('supplier'):
            p_date = getattr(dn, 'posting_date', None)
            if not p_date:
                continue
            m_str = str(p_date)[:7]
            bucket = ensure_month(summary_map, m_str)
            taxable = Decimal(str(dn.net_total or 0))
            tax_amt = Decimal(str(dn.tax_amount or 0))
            supp_gstin = (getattr(dn.supplier, 'gstin', '') or '').strip() if dn.supplier else ''
            cgst, sgst, igst, _ = split_tax(tax_amt, supp_gstin)

            bucket['debit_notes_taxable'] += taxable
            bucket['purchases'] -= taxable
            bucket['input_cgst'] -= cgst
            bucket['input_sgst'] -= sgst
            bucket['input_igst'] -= igst
            bucket['input_gst'] -= tax_amt
            bucket['debit_notes'].append({
                'id': dn.id,
                'debit_note_number': dn.debit_note_number,
                'posting_date': str(p_date),
                'supplier_name': dn.supplier_name,
                'gstin': supp_gstin or 'Unregistered',
                'taxable_value': float(taxable),
                'total_tax': float(tax_amt),
                'grand_total': float(dn.grand_total or (taxable + tax_amt)),
                'status': dn.status,
            })

        result = []
        for m_str in sorted(summary_map.keys(), reverse=True):
            row = summary_map[m_str]
            out_tax = row['output_gst']
            in_tax = row['input_gst']
            net_diff = out_tax - in_tax
            net_payable = max(Decimal('0.00'), net_diff)
            itc_cf = max(Decimal('0.00'), in_tax - out_tax)

            hsn_list = [
                {
                    'hsn_code': h['hsn_code'],
                    'description': h['description'],
                    'uqc': h['uqc'],
                    'gst_rate': h['gst_rate'],
                    'total_qty': float(h['total_qty']),
                    'taxable_value': float(h['taxable_value']),
                    'cgst': float(h['cgst']),
                    'sgst': float(h['sgst']),
                    'igst': float(h['igst']),
                    'total_tax': float(h['total_tax']),
                    'total_value': float(h['total_value']),
                }
                for h in sorted(row['hsn_map'].values(), key=lambda x: x['hsn_code'])
            ]

            result.append({
                'id': m_str,
                'month': m_str,
                'currency_symbol': symbol,
                'company_gstin': getattr(company, 'gstin', '') or getattr(company, 'tax_id', '') or '',
                'company_state': getattr(company, 'state', '') or '',
                'gross_sales': float(row['gross_sales']),
                'credit_notes_taxable': float(row['credit_notes_taxable']),
                'sales': float(row['sales']),
                'taxable_sales': float(row['sales']),
                'output_cgst': float(row['output_cgst']),
                'output_sgst': float(row['output_sgst']),
                'output_igst': float(row['output_igst']),
                'output_gst': float(out_tax),
                'gross_purchases': float(row['gross_purchases']),
                'debit_notes_taxable': float(row['debit_notes_taxable']),
                'purchases': float(row['purchases']),
                'taxable_purchases': float(row['purchases']),
                'input_cgst': float(row['input_cgst']),
                'input_sgst': float(row['input_sgst']),
                'input_igst': float(row['input_igst']),
                'input_gst': float(in_tax),
                'net_gst': float(net_diff),
                'net_payable': float(net_payable),
                'itc_carry_forward': float(itc_cf),
                'b2b_count': len(row['b2b_invoices']),
                'b2c_count': len(row['b2c_invoices']),
                'b2b_invoices': row['b2b_invoices'],
                'b2c_invoices': row['b2c_invoices'],
                'purchase_bills': row['purchase_bills'],
                'credit_notes': row['credit_notes'],
                'debit_notes': row['debit_notes'],
                'hsn_summary': hsn_list,
            })
        return Response(result, status=status.HTTP_200_OK)

class PartyOutstandingAPIView(APIView):
    def get(self, request):
        company = get_active_company(request)
        try:
            debtor_entries = GLEntry.objects.filter(account="Debtors", is_cancelled=False)
            creditor_entries = GLEntry.objects.filter(account="Creditors", is_cancelled=False)
            if company:
                debtor_entries = debtor_entries.filter(company=company)
                creditor_entries = creditor_entries.filter(company=company)

            cust_summary = debtor_entries.values('party').annotate(total_debit=Sum('debit'), total_credit=Sum('credit')).order_by('-total_debit')
            customers_data = {}
            total_receivable = Decimal('0.00')
            for c in cust_summary:
                party = c['party'] or 'Unknown'
                bal = (c['total_debit'] or Decimal('0.00')) - (c['total_credit'] or Decimal('0.00'))
                if bal > Decimal('0.00'):
                    total_receivable += bal
                customers_data[party] = float(bal)

            supp_summary = creditor_entries.values('party').annotate(total_credit=Sum('credit'), total_debit=Sum('debit')).order_by('-total_credit')
            suppliers_data = {}
            total_payable = Decimal('0.00')
            for s in supp_summary:
                party = s['party'] or 'Unknown'
                bal = (s['total_credit'] or Decimal('0.00')) - (s['total_debit'] or Decimal('0.00'))
                if bal > Decimal('0.00'):
                    total_payable += bal
                suppliers_data[party] = float(bal)

            return Response({
                'customers': customers_data,
                'suppliers': suppliers_data,
                'total_receivable': float(total_receivable),
                'total_payable': float(total_payable)
            })
        except Exception:
            return Response({'customers': {}, 'suppliers': {}, 'total_receivable': 0.0, 'total_payable': 0.0})


class PaymentEntryListCreateAPIView(generics.ListCreateAPIView):
    serializer_class = PaymentEntrySerializer

    def get_queryset(self):
        comp = get_active_company(self.request)
        qs = PaymentEntry.objects.all().order_by('-id')
        if comp:
            qs = qs.filter(company=comp)
        u = resolve_active_unit(self.request, comp)
        if u and u.unit_type != 'HO':
            qs = qs.filter(unit=u)
        return qs

    def perform_create(self, serializer):
        comp = get_active_company(self.request)
        u = resolve_active_unit(self.request, comp, default_unit_type='HO')
        vno = (self.request.data.get('voucher_no') or '').strip()
        # Voucher numbers are unique per company: payment GL rows are keyed by company + voucher_no.
        if not vno or PaymentEntry.objects.filter(company=comp, voucher_no=vno).exists():
            cnt = PaymentEntry.objects.filter(company=comp).count() + 1
            vno = f"PAY-{cnt:04d}"
            while PaymentEntry.objects.filter(company=comp, voucher_no=vno).exists():
                cnt += 1
                vno = f"PAY-{cnt:04d}"
        serializer.save(company=comp, unit=u, voucher_no=vno)


class PaymentEntryRetrieveUpdateDestroyAPIView(generics.RetrieveUpdateDestroyAPIView):
    queryset = PaymentEntry.objects.all()
    serializer_class = PaymentEntrySerializer

    @transaction.atomic
    def perform_destroy(self, instance):
        GLEntry.objects.filter(company=instance.company, unit=instance.unit, voucher_type='Payment Entry', voucher_no=instance.voucher_no).delete()
        instance.delete()


class CustomLoginView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        username = request.data.get('username') or request.data.get('email')
        password = request.data.get('password')

        if not username or not password:
            return Response({'error': 'Both username/email and password are required.'}, status=status.HTTP_400_BAD_REQUEST)

        user = authenticate(username=username, password=password)
        if not user:
            try:
                user_obj = User.objects.get(email=username)
                user = authenticate(username=user_obj.username, password=password)
            except User.DoesNotExist:
                user = None

        if not user:
            return Response({'error': 'Invalid username or password.'}, status=status.HTTP_401_UNAUTHORIZED)
        
        if not user.is_superuser:
            profile = getattr(user, 'profile', None)
            if profile and not profile.is_approved:
                return Response({'error': 'Your account has not been approved.'}, status=status.HTTP_403_FORBIDDEN)

        refresh = RefreshToken.for_user(user)
        role = 'ADMIN' if user.is_superuser else 'SALES_USER'
        company_data = None

        if hasattr(user, 'profile') and user.profile.company:
            comp = user.profile.company
            sym = getattr(comp, 'currency_symbol', '$' if 'CAD' in comp.name or 'USD' in comp.name else '₹')
            cur = getattr(comp, 'default_currency', 'CAD' if 'CAD' in comp.name else 'INR')
            company_data = {
                'id': comp.id,
                'name': comp.name,
                'currency': cur,
                'symbol': sym,
                'currency_symbol': sym,
                'country': getattr(comp, 'country', 'India')
            }

        return Response({
            'access': str(refresh.access_token),
            'refresh': str(refresh),
            'user': {
                'id': user.id,
                'username': user.username,
                'email': user.email,
                'first_name': user.first_name,
                'role': role,
                'company': company_data
            }
        }, status=status.HTTP_200_OK)


class JournalEntryViewSet(viewsets.ModelViewSet):
    queryset = JournalEntry.objects.all().order_by('-posting_date', '-id')
    serializer_class = JournalEntrySerializer


class PaymentReconciliationAPIView(APIView):
    def get(self, request):
        return Response({"invoices": [], "payments": []})


class ApproveDocumentAPIView(APIView):
    @transaction.atomic
    def post(self, request, doc_type, doc_id):
        return Response({'status': 'Approved'}, status=status.HTTP_200_OK)


class FrontendCompanyCreateView(APIView):
    # Creating a company makes the caller its ADMIN, so only an existing admin may do it.
    permission_classes = [IsCompanyAdmin]

    @transaction.atomic
    def post(self, request):
        name = request.data.get('name')
        currency = request.data.get('currency', 'INR')
        symbol = request.data.get('symbol', '$' if currency in ['CAD', 'USD'] else '₹')
        country = request.data.get('country', 'India')
        address = request.data.get('address', '')
        gstin = request.data.get('gstin', '')
        business_type = str(request.data.get('business_type', 'HYBRID')).strip().upper()
        if business_type not in ('HYBRID', 'TRADING', 'MANUFACTURING'):
            business_type = 'HYBRID'

        if not name or not str(name).strip():
            return Response({'error': 'Company name is required.'}, status=status.HTTP_400_BAD_REQUEST)
        name = str(name).strip()
        if AccountsCompany.objects.filter(name__iexact=name).exists():
            return Response({'error': f'Company "{name}" already exists! Duplicate names are not allowed.'}, status=status.HTTP_400_BAD_REQUEST)

        req_user = _resolve_gateway_user(request)
        if req_user and not req_user.is_superuser:
            prof_chk = UserProfile.objects.filter(user=req_user).select_related('company').first()
            has_existing_comp = bool(prof_chk and prof_chk.company_id)
            is_owner = AccountsCompany.objects.filter(owner_group=req_user).exists()
            if has_existing_comp and not is_owner:
                return Response({'error': 'Only the Primary Company Owner can create new group companies.'}, status=status.HTTP_403_FORBIDDEN)
        prev_owner = None
        if req_user:
            if AccountsCompany.objects.filter(owner_group=req_user).exists():
                prev_owner = req_user
            else:
                prof_tmp = UserProfile.objects.filter(user=req_user).select_related('company').first()
                prev_owner = getattr(prof_tmp.company, 'owner_group', None) if (prof_tmp and prof_tmp.company) else req_user
        company = AccountsCompany.objects.create(
            name=name,
            default_currency=currency,
            currency_symbol=symbol,
            country=country,
            address=address,
            tax_id=gstin,
            business_type=business_type,
            owner_group=prev_owner or req_user,
        )
        user_payload = None
        if req_user:
            prof, _ = UserProfile.objects.get_or_create(user=req_user)
            prev_company = prof.company
            prof.role = 'ADMIN'
            prof.company = company
            prof.assigned_unit = None
            prof.is_approved = True
            prof.save()
            try:
                from core_org.models import Company as OrgCompany, UserCompanyAccess, OrgUserProfile
                for c_obj in (prev_company, company):
                    if c_obj and getattr(c_obj, 'name', None):
                        org_c, _ = OrgCompany.objects.get_or_create(
                            name=c_obj.name,
                            defaults={
                                'currency': getattr(c_obj, 'default_currency', 'INR') or 'INR',
                                'currency_symbol': getattr(c_obj, 'currency_symbol', '₹') or '₹',
                                'country': getattr(c_obj, 'country', 'India') or 'India',
                                'address': getattr(c_obj, 'address', '') or '',
                                'gstin': getattr(c_obj, 'tax_id', '') or '',
                            }
                        )
                        UserCompanyAccess.objects.update_or_create(
                            user=req_user,
                            company=org_c,
                            defaults={'role': 'ADMIN'}
                        )
                        if c_obj.id == company.id:
                            org_p, _ = OrgUserProfile.objects.get_or_create(user=req_user)
                            org_p.active_company = org_c
                            org_p.is_approved = True
                            org_p.save()
            except Exception:
                pass
            user_payload = {
                'id': req_user.id,
                'username': req_user.username,
                'email': req_user.email,
                'first_name': req_user.first_name,
                'role': 'ADMIN',
                'company': {
                    'id': company.id,
                    'name': company.name,
                    'currency': company.default_currency,
                    'symbol': company.currency_symbol,
                    'country': company.country,
                    'business_type': company.business_type,
                }
            }

        return Response({
            'message': 'Company created successfully. You are now Admin.',
            'company': {
                'id': company.id,
                'name': company.name,
                'currency': company.default_currency,
                'symbol': company.currency_symbol,
                'currency_symbol': company.currency_symbol,
                'business_type': company.business_type
            },
            'user': user_payload
        }, status=status.HTTP_201_CREATED)


class FrontendUserCreateView(APIView):

    def post(self, request):
        return Response({'message': 'OK'}, status=status.HTTP_201_CREATED)


# --- MAKER-CHECKER APPROVAL & REJECTION ENDPOINTS ---
from rest_framework.views import APIView as _ApprovalAPIView
from rest_framework.response import Response as _ApprovalResponse
from rest_framework.exceptions import ValidationError as _ApprovalValidationError
from django.shortcuts import get_object_or_404 as _get_obj_404


class MakerCheckerApprovalAPIView(_ApprovalAPIView):
    def post(self, request, action_type, doc_type, pk):
        from backend.erp_workflow import (
            approve_and_post_sales_invoice,
            reverse_sales_invoice_on_delete,
            sync_purchase_invoice,
            reverse_purchase_invoice_on_delete,
        )

        action = str(action_type).strip().lower()
        dtype = str(doc_type).strip().lower()

        try:
            def _stamp_approval_audit(doc):
                from django.utils import timezone
                from django.contrib.auth import get_user_model
                UserModel = get_user_model()
                approver = None
                if getattr(request, 'user', None) and request.user.is_authenticated:
                    approver = request.user
                uf = []
                if hasattr(doc, 'approved_by') and approver:
                    doc.approved_by = approver
                    uf.append('approved_by')
                if hasattr(doc, 'approval_date'):
                    doc.approval_date = timezone.now()
                    uf.append('approval_date')
                if uf:
                    doc.save(update_fields=uf)

            if dtype in ('sales-invoice', 'sales_invoice', 'invoice'):
                from selling.models import SalesInvoice
                inv = _get_obj_404(SalesInvoice, pk=pk)
                if action == 'approve':
                    approve_and_post_sales_invoice(inv)
                    _stamp_approval_audit(inv)
                    return _ApprovalResponse({'status': 'Approved', 'id': inv.id})
                elif action == 'reject':
                    from backend.erp_workflow import guard_credit_notes
                    guard_credit_notes(inv)
                    reverse_sales_invoice_on_delete(inv)
                    inv.status = 'Rejected'
                    inv.save(update_fields=['status'])
                    return _ApprovalResponse({'status': 'Rejected', 'id': inv.id})

            elif dtype in ('purchase-invoice', 'purchase_invoice', 'purchase-bill', 'purchase_bill'):
                from buying.models import PurchaseInvoice
                bill = _get_obj_404(PurchaseInvoice, pk=pk)
                if action == 'approve':
                    bill.status = 'Approved'
                    bill.save(update_fields=['status'])
                    sync_purchase_invoice(bill)
                    _stamp_approval_audit(bill)
                    return _ApprovalResponse({'status': 'Approved', 'id': bill.id})
                elif action == 'reject':
                    reverse_purchase_invoice_on_delete(bill)
                    bill.status = 'Rejected'
                    bill.save(update_fields=['status'])
                    return _ApprovalResponse({'status': 'Rejected', 'id': bill.id})

            return _ApprovalResponse({'error': f'Unsupported document type: {doc_type}'}, status=400)

        except _ApprovalValidationError as exc:
            detail = exc.detail
            msg = detail.get('error') if isinstance(detail, dict) and 'error' in detail else str(detail)
            return _ApprovalResponse({'error': msg}, status=400)
        except Exception as exc:
            return _ApprovalResponse({'error': str(exc)}, status=400)


class DatabaseBackupAPIView(APIView):
    permission_classes = [IsCompanyAdmin]

    def get(self, request):
        import re as _re
        from django.apps import apps
        from django.core import serializers
        from django.http import HttpResponse
        from django.utils import timezone

        req_user = _resolve_gateway_user(request)
        if req_user and not req_user.is_superuser:
            prof = getattr(req_user, 'profile', None)
            if not prof or not prof.company_id or (prof.role or '').strip().upper() != 'ADMIN':
                return Response({'error': 'Only Company Admin can backup data.'}, status=status.HTTP_403_FORBIDDEN)
            if comp_id and str(comp_id).isdigit() and int(comp_id) != prof.company_id:
                return Response({'error': 'You can only backup your own company.'}, status=status.HTTP_403_FORBIDDEN)
            comp_id = str(prof.company_id)

        comp_id = request.GET.get('company_id') or request.headers.get('X-Company-Id')
        if comp_id and str(comp_id).isdigit():
            comp = AccountsCompany.objects.filter(id=int(comp_id)).first()
            if not comp:
                return Response({'error': 'Selected company not found.'}, status=status.HTTP_404_NOT_FOUND)

            erp_apps = {'accounts', 'stock', 'buying', 'selling', 'manufacturing'}
            all_models = [m for m in apps.get_models() if m._meta.app_label in erp_apps]

            # Separate direct company-scoped models vs child models (e.g. line items, allocations)
            direct_models = []
            child_models = []
            for m in all_models:
                if m is AccountsCompany:
                    continue
                if any(f.name == 'company' and getattr(f, 'related_model', None) is AccountsCompany for f in m._meta.fields):
                    direct_models.append(m)
                else:
                    child_models.append(m)

            collected_ids = {AccountsCompany._meta.label_lower: {comp.pk}}
            objects_to_dump = [comp]

            for m in direct_models:
                qs = m.objects.filter(company=comp).order_by('pk')
                objs = list(qs)
                collected_ids[m._meta.label_lower] = {o.pk for o in objs}
                objects_to_dump.extend(objs)

            # Iteratively collect dependent child records (items, BOM components, payment allocations, etc.)
            changed = True
            while changed:
                changed = False
                for m in child_models:
                    lbl = m._meta.label_lower
                    if lbl in collected_ids:
                        continue
                    fk_fields = [
                        f for f in m._meta.fields
                        if getattr(f, 'related_model', None) and f.related_model._meta.app_label in erp_apps
                    ]
                    if not fk_fields:
                        continue
                    if any(f.related_model._meta.label_lower in collected_ids for f in fk_fields):
                        q_filter = Q()
                        has_any_parent = False
                        for f in fk_fields:
                            p_lbl = f.related_model._meta.label_lower
                            p_ids = collected_ids.get(p_lbl, set())
                            if p_ids:
                                q_filter |= Q(**{f"{f.name}_id__in": list(p_ids)})
                                has_any_parent = True
                        objs = list(m.objects.filter(q_filter).distinct().order_by('pk')) if has_any_parent else []
                        collected_ids[lbl] = {o.pk for o in objs}
                        objects_to_dump.extend(objs)
                        changed = True

            raw_json = serializers.serialize(
                'json',
                objects_to_dump,
                indent=2,
                use_natural_foreign_keys=False,
                use_natural_primary_keys=False,
            )
            safe_name = _re.sub(r'[^A-Za-z0-9_-]+', '_', comp.name).strip('_') or f"Company_{comp.id}"
            fname = f"{safe_name}_Backup_{timezone.now().strftime('%Y-%m-%d_%H-%M')}.json"
            resp = HttpResponse(raw_json, content_type='application/json; charset=utf-8')
            resp['Content-Disposition'] = f'attachment; filename="{fname}"'
            return resp

        # Fallback: full database backup
        import io
        from django.core.management import call_command
        buf = io.StringIO()
        call_command(
            'dumpdata',
            exclude=['contenttypes', 'auth.Permission', 'sessions.Session', 'admin.LogEntry'],
            natural_foreign=True,
            natural_primary=True,
            indent=2,
            stdout=buf,
        )
        fname = f"TallyBIZ_Full_Backup_{timezone.now().strftime('%Y-%m-%d_%H-%M')}.json"
        resp = HttpResponse(buf.getvalue(), content_type='application/json; charset=utf-8')
        resp['Content-Disposition'] = f'attachment; filename="{fname}"'
        return resp


class DatabaseRestoreAPIView(APIView):
    permission_classes = [IsCompanyAdmin]

    def post(self, request):
        import json
        from django.apps import apps
        from django.contrib.auth import get_user_model
        from django.db import connection

        req_user = _resolve_gateway_user(request)
        has_companies = AccountsCompany.objects.exists()
        if has_companies and req_user and not req_user.is_superuser:
            prof = getattr(req_user, 'profile', None)
            if not prof or not prof.company_id or (prof.role or '').strip().upper() != 'ADMIN':
                return Response({'error': 'Only Company Admin can restore data.'}, status=status.HTTP_403_FORBIDDEN)

        uploaded = request.FILES.get('file')
        if uploaded:
            raw_text = uploaded.read().decode('utf-8')
        elif isinstance(request.data, dict) and 'backup_json' in request.data:
            raw_text = request.data['backup_json']
        else:
            return Response({'error': 'Please upload a valid .json backup file.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            parsed = json.loads(raw_text)
            if not isinstance(parsed, list):
                return Response({'error': 'Invalid backup format.'}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            return Response({'error': f'Invalid JSON file: {exc}'}, status=status.HTTP_400_BAD_REQUEST)

        target_comp_id = (
            request.POST.get('company_id')
            or request.GET.get('company_id')
            or request.headers.get('X-Company-Id')
        )
        if req_user and not req_user.is_superuser:
            prof = getattr(req_user, 'profile', None)
            if target_comp_id and str(target_comp_id).isdigit() and prof and prof.company_id and int(target_comp_id) != prof.company_id:
                return Response({'error': 'You can only restore data into your own company.'}, status=status.HTTP_403_FORBIDDEN)
            if prof and prof.company_id:
                target_comp_id = str(prof.company_id)

        target_comp = None
        if target_comp_id and str(target_comp_id).isdigit():
            target_comp = AccountsCompany.objects.filter(id=int(target_comp_id)).first()

        if not target_comp:
            return Response({'error': 'Please select a target company in the Gateway before restoring.'}, status=status.HTTP_400_BAD_REQUEST)

        erp_apps = {'accounts', 'stock', 'buying', 'selling', 'manufacturing'}
        # User profiles (role, company, approval) are account state, not company data: a restore must never
        # delete or rewrite them. Backup user ids don't match this DB and were remapped onto the restoring admin.
        model_map = {m._meta.label_lower: m for m in apps.get_models()
                     if m._meta.app_label in erp_apps and m._meta.label_lower != 'accounts.userprofile'}

        # Group records from JSON by model label
        records_by_model = {}
        for item in parsed:
            m_lbl = (item.get('model') or '').lower()
            if m_lbl in model_map:
                records_by_model.setdefault(m_lbl, []).append(item)

        # Determine which source company inside the backup JSON to restore
        comp_records = records_by_model.get('accounts.company', [])
        source_comp_rec = None
        source_comp_id = None

        if len(comp_records) == 1:
            source_comp_rec = comp_records[0]
            source_comp_id = source_comp_rec.get('pk')
        elif len(comp_records) > 1:
            for cr in comp_records:
                if cr.get('pk') == target_comp.id:
                    source_comp_rec = cr
                    break
            if not source_comp_rec:
                for cr in comp_records:
                    if (cr.get('fields', {}).get('name') or '').strip().lower() == target_comp.name.strip().lower():
                        source_comp_rec = cr
                        break
            if not source_comp_rec:
                source_comp_rec = comp_records[0]
            source_comp_id = source_comp_rec.get('pk')
        else:
            # Infer source_comp_id from records if accounts.company header wasn't included
            counts = {}
            for m_lbl, items in records_by_model.items():
                for it in items:
                    cid = it.get('fields', {}).get('company')
                    if isinstance(cid, int):
                        counts[cid] = counts.get(cid, 0) + 1
            if counts:
                source_comp_id = max(counts, key=counts.get)

        # Helper to resolve FK value (supports integer PK or natural-key list)
        User = get_user_model()
        default_user = req_user if (req_user and getattr(req_user, 'pk', None)) else User.objects.filter(is_superuser=True).first()

        def resolve_fk_raw(rel_model, val):
            if val is None:
                return None
            if isinstance(val, int):
                return val
            if isinstance(val, (list, tuple)) and hasattr(rel_model.objects, 'get_by_natural_key'):
                try:
                    return rel_model.objects.get_by_natural_key(*val).pk
                except Exception:
                    return None
            return val

        # Filter JSON records strictly to source_comp_id
        filtered_records = {}
        kept_pks = {'accounts.company': {source_comp_id} if source_comp_id is not None else set()}

        direct_models = [
            m for m in model_map.values()
            if m is not AccountsCompany and any(f.name == 'company' and getattr(f, 'related_model', None) is AccountsCompany for f in m._meta.fields)
        ]
        child_models = [
            m for m in model_map.values()
            if m is not AccountsCompany and m not in direct_models
        ]

        for m in direct_models:
            lbl = m._meta.label_lower
            kept = []
            pks = set()
            for it in records_by_model.get(lbl, []):
                c_val = resolve_fk_raw(AccountsCompany, it.get('fields', {}).get('company'))
                if source_comp_id is None or c_val == source_comp_id:
                    kept.append(it)
                    if it.get('pk') is not None:
                        pks.add(it['pk'])
            filtered_records[lbl] = kept
            kept_pks[lbl] = pks

        progress = True
        while progress:
            progress = False
            for m in child_models:
                lbl = m._meta.label_lower
                if lbl in filtered_records:
                    continue
                fk_fields = [
                    f for f in m._meta.fields
                    if getattr(f, 'related_model', None) and f.related_model._meta.app_label in erp_apps
                ]
                if not fk_fields:
                    continue
                if any(f.related_model._meta.label_lower in kept_pks for f in fk_fields):
                    kept = []
                    pks = set()
                    for it in records_by_model.get(lbl, []):
                        flds = it.get('fields', {})
                        matched = False
                        for f in fk_fields:
                            p_lbl = f.related_model._meta.label_lower
                            raw_v = resolve_fk_raw(f.related_model, flds.get(f.name))
                            if raw_v is not None and raw_v in kept_pks.get(p_lbl, set()):
                                matched = True
                                break
                        if matched:
                            kept.append(it)
                            if it.get('pk') is not None:
                                pks.add(it['pk'])
                    filtered_records[lbl] = kept
                    kept_pks[lbl] = pks
                    progress = True

        # Topological sort of ERP models so parents insert before children
        ordered_models = []
        visited = set()

        def visit(m):
            lbl = m._meta.label_lower
            if lbl in visited or m is AccountsCompany:
                return
            visited.add(lbl)
            for f in m._meta.fields:
                rel = getattr(f, 'related_model', None)
                if rel and rel._meta.app_label in erp_apps and rel is not AccountsCompany and rel is not m:
                    visit(rel)
            ordered_models.append(m)

        for m in model_map.values():
            visit(m)
        # Allocation.invoice_id is a plain int, invisible to the FK sort: insert it after the invoices it remaps to.
        ordered_models.sort(key=lambda m: m._meta.label_lower == 'accounts.paymentinvoiceallocation')

        try:
            with transaction.atomic():
                # 1. Clear ONLY target_comp's existing ERP data (never touches other companies!)
                for m in reversed(ordered_models):
                    lbl = m._meta.label_lower
                    if any(f.name == 'company' and getattr(f, 'related_model', None) is AccountsCompany for f in m._meta.fields):
                        m.objects.filter(company=target_comp).delete()
                    else:
                        fk_fields = [
                            f for f in m._meta.fields
                            if getattr(f, 'related_model', None) and f.related_model._meta.app_label in erp_apps
                        ]
                        q_del = Q()
                        has_rel = False
                        for f in fk_fields:
                            if any(pf.name == 'company' for pf in f.related_model._meta.fields):
                                q_del |= Q(**{f"{f.name}__company": target_comp})
                                has_rel = True
                        if has_rel:
                            m.objects.filter(q_del).delete()

                # 2. Update target_comp branding/tax/bank details from backup while preserving target_comp.name
                if source_comp_rec:
                    c_flds = source_comp_rec.get('fields', {})
                    meta_fields = [
                        'tax_id', 'address', 'gstin', 'state', 'bank_details', 'country',
                        'default_currency', 'currency_symbol', 'business_type', 'tagline',
                        'contact_person', 'phone', 'email', 'pan', 'upi_id',
                        'bank_name', 'bank_branch', 'bank_account_name', 'bank_account_no',
                        'bank_ifsc', 'invoice_terms',
                    ]
                    for mf in meta_fields:
                        if mf in c_flds and hasattr(target_comp, mf):
                            setattr(target_comp, mf, c_flds[mf])
                    target_comp.save()

                # 3. Insert records into target_comp with fresh PKs and remapped ForeignKeys
                pk_map = {'accounts.company': {source_comp_id: target_comp.pk}}
                restored_count = 0

                for m in ordered_models:
                    lbl = m._meta.label_lower
                    pk_map[lbl] = {}
                    items = filtered_records.get(lbl, [])
                    if not items:
                        continue

                    fields_by_name = {f.name: f for f in m._meta.fields}
                    for it in items:
                        old_pk = it.get('pk')
                        raw_flds = it.get('fields', {})
                        kwargs = {}

                        for fname, val in raw_flds.items():
                            f = fields_by_name.get(fname)
                            if not f or f.primary_key:
                                continue
                            if f.is_relation and getattr(f, 'related_model', None):
                                rel_m = f.related_model
                                rel_lbl = rel_m._meta.label_lower
                                if rel_m is AccountsCompany:
                                    kwargs[f"{fname}_id"] = target_comp.pk
                                elif rel_m is User:
                                    u_pk = resolve_fk_raw(User, val)
                                    if u_pk and User.objects.filter(pk=u_pk).exists():
                                        kwargs[f"{fname}_id"] = u_pk
                                    else:
                                        kwargs[f"{fname}_id"] = default_user.pk if (default_user and not f.null) else None
                                elif rel_lbl in pk_map:
                                    old_fk = resolve_fk_raw(rel_m, val)
                                    mapped_fk = pk_map[rel_lbl].get(old_fk)
                                    if mapped_fk is None and old_fk is not None:
                                        # Reuse an existing row only if it can't belong to another company.
                                        scoped = any(rf.name == 'company' for rf in rel_m._meta.fields)
                                        same = rel_m.objects.filter(pk=old_fk, **({'company': target_comp} if scoped else {}))
                                        mapped_fk = old_fk if same.exists() else None
                                    kwargs[f"{fname}_id"] = mapped_fk
                                else:
                                    kwargs[f"{fname}_id"] = resolve_fk_raw(rel_m, val)
                            else:
                                if isinstance(val, str) and getattr(f, "max_length", None) and len(val) > f.max_length:
                                    val = val[:f.max_length]
                                kwargs[fname] = val

                        # Remap PaymentInvoiceAllocation.invoice_id integer pointer
                        if lbl == 'accounts.paymentinvoiceallocation' and kwargs.get('invoice_id'):
                            inv_t = (kwargs.get('invoice_type') or '').lower()
                            old_inv_id = kwargs['invoice_id']
                            if 'purch' in inv_t or 'buy' in inv_t:
                                kwargs['invoice_id'] = pk_map.get('buying.purchaseinvoice', {}).get(old_inv_id, old_inv_id)
                            else:
                                kwargs['invoice_id'] = pk_map.get('selling.salesinvoice', {}).get(old_inv_id, old_inv_id)

                        new_obj = m(**kwargs)
                        new_obj.save()
                        if old_pk is not None:
                            pk_map[lbl][old_pk] = new_obj.pk
                        restored_count += 1

                # Reset DB sequences if PostgreSQL
                if connection.vendor == 'postgresql':
                    from django.core.management.color import no_style
                    sqls = connection.ops.sequence_reset_sql(no_style(), ordered_models)
                    with connection.cursor() as cursor:
                        for sql in sqls:
                            cursor.execute(sql)

            return Response({
                'message': f'Restored {restored_count} records into "{target_comp.name}" successfully! (Other companies untouched)'
            }, status=status.HTTP_200_OK)
        except Exception as exc:
            return Response({'error': f'Restore failed: {exc}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

class CompanyBrandingAPIView(APIView):

    def _serialize_company(self, c):
        b_name = getattr(c, 'bank_name', '') or ''
        b_acc = getattr(c, 'bank_account_no', '') or ''
        b_ifsc = getattr(c, 'bank_ifsc', '') or ''
        b_branch = getattr(c, 'bank_branch', '') or ''
        b_acc_name = getattr(c, 'bank_account_name', '') or c.name

        # Fallback parse from legacy bank_details text if dedicated fields are empty
        legacy = getattr(c, 'bank_details', '') or ''
        if legacy and not (b_name or b_acc or b_ifsc):
            for part in legacy.split('|'):
                p = part.strip()
                if p.lower().startswith('bank:'):
                    b_name = p.split(':', 1)[1].strip()
                elif 'a/c' in p.lower() or 'acc' in p.lower():
                    b_acc = p.split(':', 1)[1].strip() if ':' in p else p
                elif p.lower().startswith('ifsc:'):
                    b_ifsc = p.split(':', 1)[1].strip()

        default_terms = (
            "1. Subject to local Jurisdiction.\n"
            "2. Our Responsibility Ceases as soon as goods leaves our Premises.\n"
            "3. Goods once sold will not be taken back.\n"
            "4. Interest @18% p.a. will be charged if payment is delayed."
        )
        return {
            'id': c.id,
            'name': c.name,
            'tagline': getattr(c, 'tagline', '') or '',
            'contact_person': getattr(c, 'contact_person', '') or '',
            'phone': getattr(c, 'phone', '') or '',
            'email': getattr(c, 'email', '') or '',
            'address': c.address or '',
            'gstin': c.gstin or c.tax_id or '',
            'pan': getattr(c, 'pan', '') or ((c.gstin or '')[2:12] if len(c.gstin or '') >= 12 else ''),
            'state': c.state or 'Gujarat (24)',
            'country': c.country or 'India',
            'currency_symbol': c.currency_symbol or '₹',
            'upi_id': getattr(c, 'upi_id', '') or '',
            'bank_name': b_name,
            'bank_branch': b_branch,
            'bank_account_name': b_acc_name,
            'bank_account_no': b_acc,
            'bank_ifsc': b_ifsc,
            'bank_details': legacy,
            'logo_data_url': getattr(c, 'logo_data_url', '') or '',
            'invoice_terms': (getattr(c, 'invoice_terms', '') or '').strip() or default_terms,
        }

    def get(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        return Response(self._serialize_company(comp), status=status.HTTP_200_OK)

    def put(self, request):
        comp = get_active_company(request)
        if not comp:
            return Response({'error': 'Company not found'}, status=status.HTTP_404_NOT_FOUND)
        d = request.data or {}
        str_fields = [
            'name', 'tagline', 'contact_person', 'phone', 'email',
            'address', 'gstin', 'pan', 'state', 'upi_id',
            'bank_name', 'bank_branch', 'bank_account_name',
            'bank_account_no', 'bank_ifsc', 'logo_data_url', 'invoice_terms'
        ]
        for f in str_fields:
            if f in d and d[f] is not None:
                val = str(d[f]) if f in ('logo_data_url', 'invoice_terms', 'address') else str(d[f]).strip()
                if f == 'name' and not val:
                    continue
                if f == 'name' and AccountsCompany.objects.filter(name__iexact=val).exclude(pk=comp.pk).exists():
                    return Response({'error': f'Company "{val}" already exists! Duplicate names are not allowed.'}, status=status.HTTP_400_BAD_REQUEST)
                setattr(comp, f, val)
        if 'gstin' in d and d['gstin']:
            comp.tax_id = str(d['gstin']).strip()

        parts = []
        if comp.bank_name:
            parts.append(f"Bank: {comp.bank_name}")
        if comp.bank_account_no:
            parts.append(f"A/c No: {comp.bank_account_no}")
        if comp.bank_ifsc:
            parts.append(f"IFSC: {comp.bank_ifsc}")
        if parts:
            comp.bank_details = " | ".join(parts)

        comp.save()
        return Response(self._serialize_company(comp), status=status.HTTP_200_OK)

    def post(self, request):
        return self.put(request)
