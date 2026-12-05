"""Server-side administration. Run on the server, e.g.:

    docker compose exec app python manage.py set-admin-password

The password is typed at a prompt and stored only as a scrypt hash.
"""
import getpass
import sys

from app import _lock, db, hash_secret


def set_admin_password():
    first = getpass.getpass("New administrator password (12+ characters): ")
    if len(first) < 12:
        sys.exit("Too short; use at least 12 characters.")
    if getpass.getpass("Repeat it: ") != first:
        sys.exit("The passwords do not match.")
    with _lock:
        db.execute("insert into settings values('admin_password', ?) on conflict(key) do update set value=excluded.value", (hash_secret(first),))
        db.execute("delete from sessions where role='admin'")
    print("Administrator password set. Existing administrator sessions were signed out.")


COMMANDS = {"set-admin-password": set_admin_password}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit("Usage: python manage.py " + " | ".join(COMMANDS))
    COMMANDS[sys.argv[1]]()
