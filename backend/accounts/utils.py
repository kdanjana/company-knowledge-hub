from .roles import ADMIN, ASSIGNABLE_ROLES, AUDITOR, DEPARTMENTS, EMPLOYEE
from .roles import ADMIN, department_of, is_admin, role_of


USERNAME_TAKEN = "This username is already taken."
NO_ADMINS = "Admin accounts are created from the command line (manage.py create_admin)."


def role_from_groups(user) -> str:
    """Same result as accounts.roles.role_of, but uses prefetched groups (no query per user in lists)."""
    names = {group.name for group in user.groups.all()}
    if user.is_superuser or AUDITOR in names:
        return AUDITOR
    if ADMIN in names:
        return ADMIN
    return EMPLOYEE



def user_summary(user) -> dict:
    profile = getattr(user, "profile", None)
    return {
        "id": user.pk,
        "username": user.get_username(),
        "first_name": user.first_name,
        "last_name": user.last_name,
        "full_name": user.get_full_name(),
        "email": user.email,
        "role": role_from_groups(user),
        "department": profile.department if profile else "",
        "is_active": user.is_active,
        "is_locked": profile.is_locked() if profile else False,
        "locked_by_admin": profile.locked_by_admin if profile else False,
        "locked_until": profile.locked_until if profile else None,
        "failed_login_count": profile.failed_login_count if profile else 0,
        "last_login": user.last_login,
        "date_joined": user.date_joined,
    }


def me_payload(user) -> dict:
    if not user or not user.is_authenticated:
        return {"authenticated": False}
    return {
        "authenticated": True,
        "username": user.get_username(),
        "full_name": user.get_full_name(),
        "role": role_of(user),
        "department": department_of(user),
        "can_manage_users": is_admin(user),
    }