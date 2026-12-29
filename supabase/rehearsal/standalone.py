"""Aislar las pruebas SQL que construyen su propio esquema histórico."""
import os
from pathlib import Path
from subprocess import run, DEVNULL
from tempfile import TemporaryDirectory

from rehearse import REFERENCE_UPGRADE_TEST, SUITE, TESTS, pg_bin


# Un contrato borrado también debe romper el control. Cada alta requiere clasificación.
INDEPENDENT = {
    "20261108010000_transfer_fail_closed_standalone.test.sql",
    "20261108020000_banda_sin_comision_standalone.test.sql",
    "20261108030000_recovery_contencion_standalone.test.sql",
    "20261108040000_recovery_cierre_contenido_standalone.test.sql",
    "20261108050000_reconcile_refund_fail_closed_standalone.test.sql",
    "20261108050001_reconcile_refund_contencion_standalone.test.sql",
    "20261108060000_admin_recovery_refunds_aal2_standalone.test.sql",
    "20261111010000_wallet_realtime_and_table_seats_standalone.test.sql",
    "20261118000000_pique_restart_settlement_standalone.test.sql",
    "20261118000001_pique_restart_settlement_races_standalone.test.sql",
    "20261118010000_pique_banda_debt_collection_standalone.test.sql",
    "20261118010001_pique_banda_debt_collection_races_standalone.test.sql",
    "20261118020000_deposit_minimum_standalone.test.sql",
    "20261118040000_verify_game_recovery_financials_standalone.test.sql",
}
TAP = {
    "20260310000009_sprint_6.test.sql",
    "20260412200000_bonus_system.test.sql",
    "20260528000000_replay_rpc_rls.test.sql",
    "20260712000000_secure_player_replay_history.test.sql",
    "20260712201358_admin_global_search.test.sql",
    "20260713040000_game_recovery_idempotent_refunds.test.sql",
    "20260713070000_restrict_admin_recovery_incidents.test.sql",
    "20260713090000_admin_recovery_history.test.sql",
    "20260713100000_game_recovery_terminal_resolution.test.sql",
    "20260714000000_admin_investigations.test.sql",
    "20260714010000_game_recovery_stale_mapping_fencing.test.sql",
    "20260714020000_game_recovery_resolution_fencing.test.sql",
    "20260717000000_admin_recovery_explorer.test.sql",
    "20260718020000_reconcile_recovery_refund.test.sql",
    "20260718033000_admin_recovery_operations.test.sql",
    "20260718035000_admin_replays_summary.test.sql",
    "20260725000000_support_attachment_storage_rls.test.sql",
    "20260726010000_security_definer_grants.test.sql",
    "20260915000000_idempotent_pot_settlement.test.sql",
    "20260919010000_strix_security_hardening.test.sql",
    "20261107000000_admin_transaction_amount.test.sql",
    "20261107210000_admin_create_table.test.sql",
}


def inventory():
    active = {name for name, _ in SUITE}
    # Los nombres históricos ignorados por Git no deben cambiar la matriz local.
    files = run(["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", "*.test.sql"], cwd=TESTS,
                check=True, capture_output=True, text=True).stdout.splitlines()
    assigned = active | INDEPENDENT | TAP | {REFERENCE_UPGRADE_TEST}
    if len(assigned) != len(active) + len(INDEPENDENT) + len(TAP) + 1:
        raise RuntimeError("Una prueba figura en más de una suite")
    if assigned != set(files):
        raise RuntimeError(f"Revisar contratos ausentes o sin clasificar: {sorted(assigned ^ set(files))}")
    if not INDEPENDENT or not TAP or not active:
        raise RuntimeError("Inventario incompleto")
    return sorted(INDEPENDENT), sorted(TAP)


def execute(name):
    pg = pg_bin()
    with TemporaryDirectory(prefix="mesa-sql-") as folder:
        data = Path(folder) / "data"
        env = {"PATH": os.environ["PATH"], "PGHOST": folder, "PGPORT": "5432",
               "PGUSER": "postgres", "PGDATABASE": "postgres", "LC_ALL": "C"}
        def invoke(*args):
            run(args, cwd=TESTS, env=env, check=True, stdout=DEVNULL, timeout=120)

        invoke(pg / "initdb", "-D", data, "-U", "postgres", "--no-locale", "-A", "trust")
        invoke(pg / "pg_ctl", "-D", data, "-l", Path(folder) / "pg.log",
               "-o", f"-k {folder} -c listen_addresses=", "start")
        try:
            invoke(pg / "psql", "-Xqw", "-v", "ON_ERROR_STOP=1",
                   "-v", "apply_fix=true", "-v", "recovery_fix=true",
                   "-c", f"SET mesa_test.connection_string='host={folder} port=5432 dbname=postgres user=postgres'",
                   "-f", name)
        finally:
            invoke(pg / "pg_ctl", "-D", data, "-m", "fast", "stop")
        print("OK", name, flush=True)


if __name__ == "__main__":
    standalone, tap = inventory()
    print(f"{len(SUITE)} en ensayo, {len(standalone)} independientes, {len(tap)} requieren pgTAP")
    for test in standalone:
        execute(test)
