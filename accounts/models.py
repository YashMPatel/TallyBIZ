from decimal import Decimal
from django.db import models
from django.contrib.auth.models import User


import re as _re

def generate_company_schema_slug(name: str, existing_slugs=None) -> str:
    existing = set(existing_slugs or [])
    words = _re.findall(r'[A-Za-z0-9]+', str(name or '').strip())
    if len(words) >= 2:
        initials = ''.join(w[0].lower() for w in words[:4])
    else:
        initials = (words[0][:3].lower() if words else 'comp')
    base = f"tallybiz_{initials}"
    slug = base
    idx = 2
    while slug in existing:
        slug = f"{base}{idx}"
        idx += 1
    return slug


class Company(models.Model):
    name = models.CharField(max_length=255)
    schema_name = models.CharField(max_length=64, unique=True, blank=True, null=True)
    owner_group = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='owned_companies')
    tax_id = models.CharField(max_length=255, blank=True)
    address = models.TextField(blank=True)

    gstin = models.CharField(max_length=255, blank=True, null=True)
    state = models.CharField(max_length=100, blank=True, null=True)
    bank_details = models.TextField(blank=True, null=True)
    country = models.CharField(max_length=100, default='India')
    default_currency = models.CharField(max_length=10, default='INR')
    BUSINESS_TYPE_CHOICES = (
        ('HYBRID', 'Hybrid (Head Office + Trading + Manufacturing)'),
        ('TRADING', 'Trading Only (Buying & Selling)'),
        ('MANUFACTURING', 'Manufacturing Only'),
    )
    currency_symbol = models.CharField(max_length=10, default='₹')
    business_type = models.CharField(max_length=20, choices=BUSINESS_TYPE_CHOICES, default='HYBRID')
    parent_company = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='linked_divisions')
    tagline = models.CharField(max_length=255, blank=True, default='')
    contact_person = models.CharField(max_length=120, blank=True, default='')
    phone = models.CharField(max_length=255, blank=True, default='')
    email = models.CharField(max_length=120, blank=True, default='')
    pan = models.CharField(max_length=30, blank=True, default='')
    upi_id = models.CharField(max_length=100, blank=True, default='')
    bank_name = models.CharField(max_length=120, blank=True, default='')
    bank_branch = models.CharField(max_length=200, blank=True, default='')
    bank_account_name = models.CharField(max_length=150, blank=True, default='')
    bank_account_no = models.CharField(max_length=60, blank=True, default='')
    bank_ifsc = models.CharField(max_length=30, blank=True, default='')
    logo_data_url = models.TextField(blank=True, default='')
    invoice_terms = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    @property
    def display_code(self):
        if self.schema_name and self.schema_name.startswith('tallybiz_'):
            return 'TallyBIZ-' + self.schema_name.split('tallybiz_', 1)[1].upper()
        return (self.schema_name or f'COMP-{self.id}').upper()

    def save(self, *args, **kwargs):
        if not self.schema_name:
            qs = Company.objects.exclude(pk=self.pk).values_list('schema_name', flat=True)
            self.schema_name = generate_company_schema_slug(self.name, qs)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.display_code})" 



class BusinessUnit(models.Model):
    UNIT_TYPE_CHOICES = (
        ('HO', 'Head Office'),
        ('TRADING', 'Trading Division'),
        ('MANUFACTURING', 'Manufacturing Unit'),
        ('CUSTOM', 'Custom Branch / Unit'),
    )
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='business_units')
    code = models.CharField(max_length=30)
    name = models.CharField(max_length=120)
    unit_type = models.CharField(max_length=20, choices=UNIT_TYPE_CHOICES, default='CUSTOM')
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('company', 'code')
        ordering = ['id']

    def __str__(self):
        return f"{self.company.name} - {self.name}"


def ensure_default_units(company):
    defaults = [
        ('HO', 'Head Office', 'HO'),
        ('TRADING', 'Trading Division', 'TRADING'),
        ('MFG', 'Manufacturing Unit', 'MANUFACTURING'),
    ]
    created_map = {}
    for code, name, utype in defaults:
        obj, _ = BusinessUnit.objects.get_or_create(
            company=company,
            code=code,
            defaults={'name': name, 'unit_type': utype, 'is_active': True}
        )
        created_map[utype] = obj
    return created_map


class UserProfile(models.Model):
    ROLE_CHOICES = (
        ('ADMIN', 'Owner / Admin'),
        ('CA', 'Chartered Accountant (CA)'),
        ('CEO', 'CEO'),
        ('GM', 'General Manager (GM)'),
        ('MANAGER', 'Manager'),
        ('ACCOUNTANT', 'Accountant'),
        ('STAFF', 'Division Staff'),
        ('SALES_PURCHASE', 'Sales & Purchase Department'),
        ('FACTORY', 'Factory / Production Unit'),
        ('SALES_USER', 'Sales User'),
    )
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='profile')
    role = models.CharField(max_length=30, choices=ROLE_CHOICES, default='SALES_PURCHASE')
    company = models.ForeignKey(Company, on_delete=models.SET_NULL, null=True, blank=True, related_name='users')
    is_approved = models.BooleanField(default=False)
    assigned_unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True, related_name='assigned_users')
    max_approval_limit = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    custom_permissions = models.JSONField(default=list, blank=True)

    def __str__(self):
        return f"{self.user.username} ({self.role})"


class ApprovalLimitSetting(models.Model):
    company = models.OneToOneField(Company, on_delete=models.CASCADE, related_name='approval_limits')
    manager_limit = models.DecimalField(max_digits=14, decimal_places=2, default=25000.00)
    gm_limit = models.DecimalField(max_digits=14, decimal_places=2, default=100000.00)
    ceo_limit = models.DecimalField(max_digits=14, decimal_places=2, default=500000.00)
    ca_limit = models.DecimalField(max_digits=14, decimal_places=2, default=1000000.00)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Approval Limits - {self.company.name}" 


class PaymentEntry(models.Model):
    company = models.ForeignKey(Company, on_delete=models.CASCADE, null=True, blank=True, related_name='payments')
    unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True, related_name='payments')
    bank_account = models.ForeignKey('CompanyBankAccount', on_delete=models.SET_NULL, null=True, blank=True, related_name='payment_entries')
    voucher_no = models.CharField(max_length=255)
    posting_date = models.DateField()
    payment_type = models.CharField(max_length=20)
    party_type = models.CharField(max_length=20)
    party_name = models.CharField(max_length=150)
    mode_of_payment = models.CharField(max_length=255)
    paid_amount = models.DecimalField(max_digits=12, decimal_places=2)
    reference_no = models.CharField(max_length=100, blank=True, null=True)
    remarks = models.TextField(blank=True, null=True)

    def __str__(self):
        return f"{self.voucher_no} - {self.party_name}"


class JournalEntry(models.Model):
    voucher_no = models.CharField(max_length=255)
    posting_date = models.DateField()
    voucher_type = models.CharField(max_length=255, default='Journal Entry')
    narration = models.TextField(blank=True, null=True)
    total_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)

    def __str__(self):
        return f"{self.voucher_no} on {self.posting_date}"


class JournalEntryLine(models.Model):
    parent = models.ForeignKey(JournalEntry, on_delete=models.CASCADE, related_name='lines')
    account = models.CharField(max_length=100)
    party_type = models.CharField(max_length=255, null=True, blank=True)
    party_name = models.CharField(max_length=150, null=True, blank=True)
    debit = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    credit = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)


class GLEntry(models.Model):
    company = models.ForeignKey(Company, on_delete=models.CASCADE, null=True, blank=True, related_name='gl_entries')
    unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True, related_name='gl_entries')
    posting_date = models.DateField()
    account = models.CharField(max_length=100)
    party_type = models.CharField(max_length=255, null=True, blank=True)
    party = models.CharField(max_length=150, null=True, blank=True)
    voucher_type = models.CharField(max_length=255)
    voucher_no = models.CharField(max_length=255)
    against = models.CharField(max_length=100, null=True, blank=True)
    debit = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    credit = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    remarks = models.TextField(null=True, blank=True)
    is_cancelled = models.BooleanField(default=False)

    def __str__(self):
        return f"{self.posting_date} | {self.account} | Dr: {self.debit} Cr: {self.credit}"


class PaymentInvoiceAllocation(models.Model):
    payment = models.ForeignKey(PaymentEntry, on_delete=models.CASCADE, related_name='allocations')
    invoice_type = models.CharField(max_length=255)
    invoice_id = models.IntegerField()
    invoice_number = models.CharField(max_length=255)
    allocated_amount = models.DecimalField(max_digits=12, decimal_places=2)

    def __str__(self):
        return f"{self.payment.voucher_no} -> {self.invoice_number} ({self.allocated_amount})"


class AuthorizationRule(models.Model):
    document_type = models.CharField(max_length=255)
    approver_role = models.CharField(max_length=20, default='MANAGER')
    min_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)

# --- AUTO CREATE USER PROFILE ON SIGNUP / ADMIN CREATION ---
from django.db.models.signals import post_save
from django.dispatch import receiver

@receiver(post_save, sender=User)
def auto_create_user_profile(sender, instance, created, **kwargs):
    if created:
        is_admin = bool(instance.is_superuser or instance.is_staff)
        default_comp = Company.objects.first()
        UserProfile.objects.get_or_create(
            user=instance,
            defaults={
                'role': 'Admin' if is_admin else 'Sales User',
                'company': default_comp,
                'is_approved': is_admin
            }
        )


@receiver(post_save, sender=Company)
def auto_create_company_units(sender, instance, created, **kwargs):
    if created:
        ensure_default_units(instance)


class UnitPettyCashTransaction(models.Model):
    TXN_TYPES = (
        ('BANK_WITHDRAWAL', 'Bank Cash Withdrawal to Division (+)'),
        ('HO_ALLOCATION', 'Head Office Credit Allocation (+)'),
        ('COUNTER_EXPENSE', 'Counter Receipt / Daily Expense (-)'),
        ('CASH_DEPOSIT', 'Cash Deposit Back to Bank (-)'),
        ('SCRAP_INCOME', 'Scrap / Waste Cash Received (+)'),
    )
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='petty_cash_txns')
    unit = models.ForeignKey(BusinessUnit, on_delete=models.CASCADE, related_name='petty_cash_txns')
    voucher_no = models.CharField(max_length=255)
    posting_date = models.DateField()
    txn_type = models.CharField(max_length=30, choices=TXN_TYPES)
    party_or_payee = models.CharField(max_length=150, blank=True, default='')
    expense_head = models.CharField(max_length=100, default='Daily Unit Expense')
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    description = models.TextField(blank=True, default='')
    created_by = models.CharField(max_length=150, blank=True, default='')
    sent_to_ho = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-posting_date', '-id']

    def __str__(self):
        return f"{self.voucher_no} ({self.unit.name}) - {self.amount}"


class DepartmentRequest(models.Model):
    REQ_TYPES = (
        ('SALARY', 'Worker Salary Payout Request'),
        ('EXPENSE', 'Unit Expense / Maintenance Request'),
        ('PETTY_TOPUP', 'Petty Cash Credit Top-Up Request'),
        ('MATERIAL_PURCHASE', 'Raw Material / Outsource Purchase Request'),
        ('PRODUCTION_ORDER', 'Sales to Factory Production Request'),
    )
    STATUS_CHOICES = (
        ('OPEN', 'Pending Approval'),
        ('RECONFIRM_NEEDED', 'Accounts Re-Confirm Query'),
        ('APPROVED', 'Approved / Ready for Accounts'),
        ('COMPLETED_PAID', 'Paid & GL Posted (Sent to Dept)'),
        ('CLOSED', 'Accepted & Cleared by Dept'),
        ('REJECTED', 'Rejected'),
    )
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='dept_requests')
    from_unit = models.ForeignKey(BusinessUnit, on_delete=models.CASCADE, related_name='outgoing_requests')
    to_unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True, related_name='incoming_requests')
    request_no = models.CharField(max_length=255)
    posting_date = models.DateField()
    request_type = models.CharField(max_length=30, choices=REQ_TYPES)
    title = models.CharField(max_length=200)
    details = models.TextField(blank=True, default='')
    line_items = models.JSONField(default=list, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    status = models.CharField(max_length=25, choices=STATUS_CHOICES, default='OPEN')
    requested_by = models.CharField(max_length=150, blank=True, default='')
    current_approver_role = models.CharField(max_length=30, blank=True, default='MANAGER')
    approved_by_name = models.CharField(max_length=150, blank=True, default='')
    approved_by_role = models.CharField(max_length=50, blank=True, default='')
    reconfirm_note = models.TextField(blank=True, default='')
    payment_mode = models.CharField(max_length=50, blank=True, default='')
    payment_ref_no = models.CharField(max_length=100, blank=True, default='')
    gl_posted = models.BooleanField(default=False)
    resolved_by = models.CharField(max_length=150, blank=True, default='')
    resolution_note = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-id']

    def __str__(self):
        return f"{self.request_no} - {self.title} ({self.status})"


class DocumentQueryFlag(models.Model):
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='query_flags')
    unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True)
    doc_type = models.CharField(max_length=50)
    doc_ref = models.CharField(max_length=120)
    entry_created_by = models.CharField(max_length=150, blank=True, default='')
    flagged_by_name = models.CharField(max_length=150)
    flagged_by_role = models.CharField(max_length=50)
    query_message = models.TextField()
    staff_reply = models.TextField(blank=True, default='')
    is_resolved = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-id']

    def __str__(self):
        return f"{self.doc_type} {self.doc_ref} - Flagged by {self.flagged_by_role}" 


class CompanyBankAccount(models.Model):
    PURPOSE_CHOICES = (
        ('GENERAL', 'Head Office / General Account'),
        ('PARTNER_LOAN', 'Partner Capital & Loan Account'),
        ('SALES_PURCHASE', 'Sales & Purchase Account'),
        ('FACTORY', 'Factory / Manufacturing Unit Account'),
    )
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='bank_accounts')
    unit = models.ForeignKey(BusinessUnit, on_delete=models.SET_NULL, null=True, blank=True, related_name='bank_accounts')
    account_name = models.CharField(max_length=120)
    bank_name = models.CharField(max_length=120, blank=True, default='')
    account_number = models.CharField(max_length=60, blank=True, default='')
    ifsc_code = models.CharField(max_length=30, blank=True, default='')
    purpose = models.CharField(max_length=30, choices=PURPOSE_CHOICES, default='GENERAL')
    opening_balance = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['id']

    @property
    def ledger_name(self):
        return f"Bank - {self.account_name}"

    def get_available_balance(self):
        qs = GLEntry.objects.filter(
            company_id=self.company_id,
            is_cancelled=False,
            account=self.ledger_name,
        )
        if self.unit_id:
            qs = qs.filter(unit_id=self.unit_id)
        agg = qs.aggregate(dr=models.Sum('debit'), cr=models.Sum('credit'))
        dr = agg['dr'] or Decimal('0.00')
        cr = agg['cr'] or Decimal('0.00')
        has_opening_gl = qs.filter(voucher_type='Opening Balance').exists()
        unposted_opening = Decimal('0.00') if has_opening_gl else Decimal(str(self.opening_balance or '0.00'))
        return (unposted_opening + Decimal(str(dr)) - Decimal(str(cr))).quantize(Decimal('0.01'))

    def __str__(self):
        return f"{self.account_name} ({self.get_purpose_display()})"


class CompanyPartner(models.Model):
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='partners')
    partner_name = models.CharField(max_length=150)
    share_percentage = models.DecimalField(max_digits=6, decimal_places=2, default=0.00)
    capital_cash_bank = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    asset_contribution = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    asset_description = models.CharField(max_length=255, blank=True, default='')
    drawings_withdrawn = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    phone = models.CharField(max_length=255, blank=True, default='')
    notes = models.TextField(blank=True, default='')
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['id']

    def __str__(self):
        return f"{self.partner_name} ({self.share_percentage}%)"


class CompanyLoan(models.Model):
    LOAN_TYPES = (
        ('BANK_LOAN', 'Bank Loan / Term Loan / CC'),
        ('PARTNER_LOAN', 'Partner Unsecured Loan'),
        ('PRIVATE_UDHARI', 'Private Lender / Udhari Fund'),
    )
    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='loans')
    bank_account = models.ForeignKey(CompanyBankAccount, on_delete=models.SET_NULL, null=True, blank=True, related_name='loans')
    loan_code = models.CharField(max_length=255)
    lender_name = models.CharField(max_length=150)
    loan_type = models.CharField(max_length=30, choices=LOAN_TYPES, default='PRIVATE_UDHARI')
    start_date = models.DateField()
    principal_amount = models.DecimalField(max_digits=14, decimal_places=2)
    interest_rate = models.DecimalField(max_digits=6, decimal_places=2, default=0.00)
    repaid_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    notes = models.TextField(blank=True, default='')
    is_closed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-start_date', '-id']

    def __str__(self):
        return f"{self.loan_code} - {self.lender_name}"


from django.db.models.signals import post_save
from django.dispatch import receiver

@receiver(post_save, sender=Company)
def auto_provision_company_tenant(sender, instance, created, **kwargs):
    if created and instance.schema_name:
        try:
            from backend.tenant_db import provision_tenant_tables
            provision_tenant_tables(instance.schema_name)
        except Exception:
            pass
