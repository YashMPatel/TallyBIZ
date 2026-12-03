from rest_framework import status, permissions, viewsets
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from django.contrib.auth import get_user_model
from django.utils import timezone
from .models import Company, OrgUserProfile, UserCompanyAccess
from .serializers import (
    CompanySerializer,
    UserSignupSerializer,
    UserDetailSerializer,
    ChangePasswordSerializer,
    UserCompanyAccessSerializer,
    AdminUserApprovalSerializer
)

User = get_user_model()


# 1. Company CRUD ViewSet
class CompanyViewSet(viewsets.ModelViewSet):
    serializer_class = CompanySerializer

    def get_queryset(self):
        user = self.request.user
        # Return all companies for superuser
        if user.is_superuser:
            return Company.objects.all().order_by('id')
        # Return active companies assigned to regular user
        return Company.objects.filter(org_user_accesses__user=user, is_active=True).distinct()


# 2. User Registration / Signup API (Public)
@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def register_user(request):
    serializer = UserSignupSerializer(data=request.data)
    if serializer.is_valid():
        user = serializer.save()
        mode = getattr(user, '_signup_mode', 'SELF_COMPANY')
        comp_name = getattr(user, '_signup_company_name', '')
        if mode == 'INVITED':
            msg = f"Registration submitted for {comp_name}! Your account is pending admin approval."
        else:
            msg = f"Workspace '{comp_name}' created! You can sign in right now as Admin."
        return Response({
            "message": msg,
            "mode": mode,
            "company_name": comp_name,
            "auto_approved": mode != 'INVITED',
        }, status=status.HTTP_201_CREATED)
    return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


@api_view(['GET'])
@permission_classes([permissions.AllowAny])
def inspect_invite_token(request):
    from django.core.signing import TimestampSigner, BadSignature, SignatureExpired
    from accounts.models import Company as AccountsCompany

    token = (request.GET.get('token') or '').strip()
    if not token:
        return Response({'error': 'Invite token is required.'}, status=status.HTTP_400_BAD_REQUEST)
    signer = TimestampSigner(salt='tallybiz-staff-invite')
    try:
        payload = signer.unsign_object(token, max_age=7 * 86400)
    except SignatureExpired:
        return Response({'error': 'This invite link has expired.'}, status=status.HTTP_400_BAD_REQUEST)
    except BadSignature:
        return Response({'error': 'Invalid invite link.'}, status=status.HTTP_400_BAD_REQUEST)

    comp = AccountsCompany.objects.filter(id=payload.get('company_id')).first()
    if not comp:
        return Response({'error': 'Invited company not found.'}, status=status.HTTP_404_NOT_FOUND)

    return Response({
        'valid': True,
        'company_id': comp.id,
        'company_name': comp.name,
        'username': payload.get('username') or '',
        'first_name': payload.get('first_name') or '',
        'last_name': payload.get('last_name') or '',
        'role': payload.get('role') or 'Sales User',
    })


def _get_authenticated_user(request):
    if getattr(request, 'user', None) and request.user.is_authenticated:
        return request.user
    raw_req = getattr(request, '_request', None)
    if raw_req and getattr(raw_req, 'user', None) and raw_req.user.is_authenticated:
        return raw_req.user
    uid = request.headers.get('X-User-ID') or request.META.get('HTTP_X_USER_ID')
    uname = request.headers.get('X-Username') or request.META.get('HTTP_X_USERNAME')
    if uid:
        u = User.objects.filter(id=uid).first()
        if u:
            return u
    if uname:
        u = User.objects.filter(username__iexact=uname).first()
        if u:
            return u
    return None


# 3. User Profile API
@api_view(['GET', 'PUT'])
@permission_classes([permissions.AllowAny])
def user_profile(request):
    user = _get_authenticated_user(request)
    if not user:
        return Response({"detail": "Authentication credentials were not provided."}, status=status.HTTP_401_UNAUTHORIZED)

    profile, _ = OrgUserProfile.objects.get_or_create(user=user)

    if request.method == 'GET':
        serializer = UserDetailSerializer(user)
        data = dict(serializer.data)
        data['phone'] = profile.phone or ''
        data['gender'] = profile.gender or 'OTHER'
        data['address'] = profile.address or ''
        # Live RBAC fields so the client can refresh a stale login snapshot (same fallback as UniversalLoginView).
        from accounts.models import UserProfile as _AccUserProf
        acc = _AccUserProf.objects.filter(user=user).first()
        data['role'] = (acc and acc.role) or ('ADMIN' if user.is_superuser or user.is_staff else 'STAFF')
        raw_cp = (acc and acc.custom_permissions) if isinstance(getattr(acc, 'custom_permissions', None), dict) else {}
        role_u = str(data['role'] or '').strip().upper()
        is_adm = bool(user.is_superuser or user.is_staff or role_u in ('ADMIN', 'SUPERADMIN'))
        data['custom_permissions'] = (acc and acc.custom_permissions) or []
        data['profile_verified'] = True if is_adm else bool(raw_cp.get('profile_verified', False))
        data['has_pending_profile'] = bool(raw_cp.get('pending_profile'))
        return Response(data)

    elif request.method == 'PUT':
        import re as _re
        d = request.data or {}
        raw_phone = str(d.get('phone', '') or '').strip()
        if raw_phone:
            digits_only = _re.sub(r'\D', '', raw_phone)
            local_10 = digits_only[-10:] if len(digits_only) >= 10 else digits_only
            if len(local_10) != 10:
                return Response({'error': 'Phone number must be exactly 10 digits.'}, status=400)
            for p_obj in OrgUserProfile.objects.exclude(user=user):
                ex_digits = _re.sub(r'\D', '', str(p_obj.phone or ''))
                if ex_digits and ex_digits[-10:] == local_10:
                    return Response({'error': 'This phone number is already registered with another user. Please change your number.'}, status=400)
        new_email = str(d.get('email', '') or '').strip().lower()
        if new_email:
            UModel = get_user_model()
            if UModel.objects.filter(email__iexact=new_email).exclude(id=user.id).exists():
                return Response({'error': 'This email address is already registered with another user. Please use a different email.'}, status=400)
        fn = str(d.get('first_name', '') or '').strip()
        ln = str(d.get('last_name', '') or '').strip()
        if fn:
            UModel = get_user_model()
            if UModel.objects.filter(first_name__iexact=fn, last_name__iexact=ln).exclude(id=user.id).exists():
                return Response({'error': 'A user with this exact full name already exists. Please use a unique name.'}, status=400)
        from accounts.models import UserProfile as _AccUserProf
        acc = _AccUserProf.objects.filter(user=user).first()
        role_upper = str((acc and acc.role) or '').strip().upper()
        is_admin_user = bool(user.is_superuser or user.is_staff or role_upper in ('ADMIN', 'SUPERADMIN'))
        if not is_admin_user and acc is not None:
            raw_cp = acc.custom_permissions if isinstance(acc.custom_permissions, dict) else {'allowed': acc.custom_permissions or [], 'revoked': []}
            raw_cp['pending_profile'] = {
                'first_name': request.data.get('first_name', user.first_name),
                'last_name': request.data.get('last_name', user.last_name),
                'email': request.data.get('email', user.email),
                'phone': request.data.get('phone', profile.phone),
                'gender': request.data.get('gender', profile.gender),
                'address': request.data.get('address', profile.address),
            }
            acc.custom_permissions = raw_cp
            acc.save()
            serializer = UserDetailSerializer(user)
            data = dict(serializer.data)
            data.update({'phone': profile.phone or '', 'gender': profile.gender or 'OTHER', 'address': profile.address or '', 'pending_approval': True, 'message': 'Profile changes submitted for Admin approval.'})
            return Response(data)
        user.first_name = request.data.get('first_name', user.first_name)
        user.last_name = request.data.get('last_name', user.last_name)
        if 'email' in request.data:
            user.email = request.data.get('email', user.email)
        user.save()

        profile.phone = request.data.get('phone', profile.phone)
        profile.gender = request.data.get('gender', profile.gender)
        profile.address = request.data.get('address', profile.address)
        profile.save()

        serializer = UserDetailSerializer(user)
        data = dict(serializer.data)
        data['phone'] = profile.phone or ''
        data['gender'] = profile.gender or 'OTHER'
        data['address'] = profile.address or ''
        data['message'] = "Profile updated successfully."
        return Response(data)


# 4. Change Password API
@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def change_password(request):
    user = _get_authenticated_user(request)
    if not user:
        return Response({"detail": "Authentication credentials were not provided."}, status=status.HTTP_401_UNAUTHORIZED)

    old_password = request.data.get('old_password', '')
    new_password = request.data.get('new_password', '')
    if not old_password or not new_password:
        return Response({"error": "Both current and new passwords are required."}, status=status.HTTP_400_BAD_REQUEST)

    if not user.check_password(old_password):
        return Response({"error": "Current password is incorrect."}, status=status.HTTP_400_BAD_REQUEST)

    if len(new_password) < 4:
        return Response({"error": "New password must be at least 4 characters long."}, status=status.HTTP_400_BAD_REQUEST)

    user.set_password(new_password)
    user.save()
    from accounts.models import UserProfile as _AccUserProf
    acc = _AccUserProf.objects.filter(user=user).first()
    if acc is not None:
        cp = dict(acc.custom_permissions) if isinstance(acc.custom_permissions, dict) else {'allowed': acc.custom_permissions or [], 'revoked': []}
        cp.pop('temp_password', None)
        cp['password_changed_by_user'] = True
        acc.custom_permissions = cp
        acc.save(update_fields=['custom_permissions'])
    return Response({"message": "Password changed successfully."})


# 5. Switch Active Company API (Multi-Company Switcher)
@api_view(['POST'])
def switch_active_company(request):
    company_id = request.data.get('company_id')
    if not company_id:
        return Response({"error": "Company ID is required."}, status=status.HTTP_400_BAD_REQUEST)

    user = request.user
    has_access = user.is_superuser or UserCompanyAccess.objects.filter(user=user, company_id=company_id).exists()
    if not has_access:
        return Response({"error": "You do not have permission to access this company."}, status=status.HTTP_403_FORBIDDEN)

    profile, _ = OrgUserProfile.objects.get_or_create(user=user)
    try:
        company = Company.objects.get(id=company_id)
        profile.active_company = company
        profile.save()
        return Response({
            "message": f"Active company switched to '{company.name}'.",
            "company_id": company.id,
            "company_name": company.name,
            "company_code": company.company_code
        })
    except Company.DoesNotExist:
        return Response({"error": "Company not found."}, status=status.HTTP_404_NOT_FOUND)


# 6. Admin: List Pending Users (Excluding Superusers)
@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def list_pending_users(request):
    pending_profiles = OrgUserProfile.objects.filter(
        is_approved=False,
        user__is_superuser=False
    ).select_related('user')
    users = [p.user for p in pending_profiles]
    serializer = UserDetailSerializer(users, many=True)
    return Response(serializer.data)


# 7. Admin: Approve / Reject User Access & Assign Roles
@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
def approve_user_access(request):
    serializer = AdminUserApprovalSerializer(data=request.data)
    if serializer.is_valid():
        user_id = serializer.validated_data['user_id']
        is_approved = serializer.validated_data['is_approved']
        company_ids = serializer.validated_data.get('company_ids', [])
        role = serializer.validated_data.get('role', 'SALES_USER')

        try:
            target_user = User.objects.get(id=user_id)
            profile, _ = OrgUserProfile.objects.get_or_create(user=target_user)
            profile.is_approved = is_approved
            profile.approved_by = request.user
            profile.approved_at = timezone.now() if is_approved else None
            profile.save()

            if is_approved and company_ids:
                for c_id in company_ids:
                    try:
                        comp = Company.objects.get(id=c_id)
                        UserCompanyAccess.objects.update_or_create(
                            user=target_user,
                            company=comp,
                            defaults={'role': role}
                        )
                    except Company.DoesNotExist:
                        continue

                # Set first assigned company as active if none set
                if not profile.active_company:
                    profile.active_company_id = company_ids[0]
                    profile.save()

            status_text = "approved" if is_approved else "rejected"
            return Response({"message": f"User '{target_user.username}' has been {status_text} successfully."})
        except User.DoesNotExist:
            return Response({"error": "User not found."}, status=status.HTTP_404_NOT_FOUND)

    return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def forgot_password(request):
    import secrets
    import string
    from django.conf import settings
    from django.core.mail import send_mail
    from django.db.models import Q
    from accounts.models import UserProfile as AccountsUserProfile

    identifier = str(request.data.get('identifier') or request.data.get('username') or request.data.get('email') or '').strip()
    if not identifier:
        return Response({'error': 'Please enter your Username or Registered Email.'}, status=status.HTTP_400_BAD_REQUEST)

    user = User.objects.filter(Q(username__iexact=identifier) | Q(email__iexact=identifier)).first()
    if not user:
        return Response({'error': 'No active account found with that Username or Email.'}, status=status.HTTP_404_NOT_FOUND)

    acc_prof = AccountsUserProfile.objects.filter(user=user).first()
    org_prof = OrgUserProfile.objects.filter(user=user).first()
    raw_cp = (acc_prof.custom_permissions if acc_prof and isinstance(acc_prof.custom_permissions, dict) else {}) or {}

    if not user.is_active or raw_cp.get('deactivated') is True:
        return Response(
            {'error': 'This account has been deactivated by the Admin. Password reset is blocked.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    is_super = bool(user.is_superuser or user.is_staff or (acc_prof and str(acc_prof.role or '').strip().upper() in ('ADMIN', 'SUPERADMIN')))
    is_approved = bool(is_super or (acc_prof and acc_prof.is_approved) or (org_prof and org_prof.is_approved))
    if not is_approved:
        return Response(
            {'error': 'Your account is pending Admin approval and cannot reset password yet.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    recipient = (user.email or '').strip()
    if not recipient or '@' not in recipient:
        return Response(
            {'error': 'No valid email address is registered on this account. Please contact your Company Admin.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    alphabet = string.ascii_letters + string.digits
    temp_pw = 'TB@' + ''.join(secrets.choice(alphabet) for _ in range(7))
    user.set_password(temp_pw)
    user.save(update_fields=['password'])

    parts = recipient.split('@')
    masked_email = (parts[0][:2] + '***@' + parts[1]) if len(parts[0]) > 2 else ('***@' + parts[1])

    smtp_configured = bool(getattr(settings, 'EMAIL_HOST', '') and getattr(settings, 'EMAIL_HOST_USER', ''))
    try:
        send_mail(
            subject='TallyBIZ ERP — Temporary Password Reset',
            message=(
                f"Hello {user.first_name or user.username},\n\n"
                f"A temporary password has been generated for your TallyBIZ ERP account.\n\n"
                f"Username: {user.username}\n"
                f"Temporary Password: {temp_pw}\n\n"
                f"Please sign in using this temporary password and change it immediately from your User Profile.\n\n"
                f"— TallyBIZ Security"
            ),
            from_email=getattr(settings, 'DEFAULT_FROM_EMAIL', 'noreply@tallybiz.yantresh.com'),
            recipient_list=[recipient],
            fail_silently=False,
        )
    except Exception as exc:
        return Response(
            {'error': f'Failed to send email ({exc}). Please contact your Admin to reset password.'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    if smtp_configured:
        return Response({'message': f'Temporary password sent to your registered email ({masked_email}).'}, status=status.HTTP_200_OK)
    return Response({
        'message': f'Temporary password generated for {masked_email} (Email SMTP not yet configured on server — check server console or use temporary password below):',
        'temp_password_preview': temp_pw,
    }, status=status.HTTP_200_OK)
