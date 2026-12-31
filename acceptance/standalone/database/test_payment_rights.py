"""Payment-specific scopes and immutable encrypted material on a fresh restricted connection."""
from standalone import DatabaseCase


class PaymentRights(DatabaseCase):
    def test_runtime_and_scope(self):
        actions = self.db.execute("""
            SELECT action_key,extent FROM permission_action WHERE section='付款管理'
        """).fetchall()
        self.assertEqual(dict(actions), {
            "payment.create": "all", **{"payment."+action: "payment" for action in (
                "read", "amount", "handle", "approve", "close", "void", "download", "manage", "reveal")}
        })
        self.assertFalse(self.db.execute("""
            SELECT FROM role_permission WHERE starts_with(action_key,'payment.')
        """).fetchall())
        for table in ("request_account", "request_successor", "request_review_file"):
            row = self.db.execute("""
                SELECT current_user,has_table_privilege(%s,'SELECT'),has_table_privilege(%s,'INSERT'),
                    has_any_column_privilege(%s,'UPDATE'),has_table_privilege(%s,'DELETE')
            """, (table,)*4).fetchone()
            self.assertEqual(row, ("tf_runtime", True, True, False, False))
