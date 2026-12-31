#!/usr/bin/env python3
"""
Optional human-only terminal helper for inspecting ~/Library/Messages/chat.db.

Privacy default:
- By default, refuses to print chat IDs, display names, counts, or date spans to
  stdout so cloud-backed coding agents cannot accidentally ingest private chat
  metadata. Use `python3 scripts/select-chat.py` instead for a local-only
  127.0.0.1 browser chooser.
- Only prints the local table when explicitly invoked by a human in their own
  terminal with `--show-metadata`.
"""
import argparse
import os
import sqlite3
import sys
import urllib.parse


def main():
    parser = argparse.ArgumentParser(
        description="Optional human-only terminal listing of local macOS iMessage group chats (read-only)."
    )
    parser.add_argument("--db", default=os.path.expanduser("~/Library/Messages/chat.db"), help="Path to chat.db")
    parser.add_argument("--year", type=int, default=2026, help="Filter counts for this calendar year")
    parser.add_argument("--limit", type=int, default=25, help="Max chats to display")
    parser.add_argument(
        "--show-metadata",
        action="store_true",
        help="Explicitly allow printing chat IDs, display names, counts, and date spans to stdout (human terminal only).",
    )
    args = parser.parse_args()

    if not args.show_metadata:
        print(
            "Refusing to print chat IDs, display names, counts, or dates to stdout by default.\n"
            "Run `python3 scripts/select-chat.py` to pick a chat in a private local browser chooser\n"
            "(or pass `--show-metadata` only in a manual human terminal outside cloud-agent context).",
            file=sys.stderr,
        )
        sys.exit(2)

    if not os.path.exists(args.db):
        print("Local Messages database not found. Check macOS Full Disk Access.", file=sys.stderr)
        sys.exit(1)

    uri = f"file:{urllib.parse.quote(args.db, safe='/')}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    cur = conn.cursor()

    cur.execute(
        """
        SELECT
            c.ROWID AS chat_id,
            COALESCE(NULLIF(TRIM(c.display_name), ''), '(unnamed group)') AS name,
            COUNT(DISTINCT chj.handle_id) + 1 AS member_count,
            COUNT(DISTINCT cmj.message_id) AS total_msgs,
            SUM(CASE WHEN strftime('%Y', datetime(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) = ? THEN 1 ELSE 0 END) AS year_msgs,
            MIN(date(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) AS first_day,
            MAX(date(m.date/1000000000 + 978307200, 'unixepoch', 'localtime')) AS last_day
        FROM chat c
        JOIN chat_message_join cmj ON c.ROWID = cmj.chat_id
        JOIN message m ON m.ROWID = cmj.message_id
        LEFT JOIN chat_handle_join chj ON c.ROWID = chj.chat_id
        GROUP BY c.ROWID
        HAVING member_count >= 2 AND year_msgs > 0
        ORDER BY year_msgs DESC, total_msgs DESC
        LIMIT ?
        """,
        (str(args.year), args.limit),
    )

    rows = cur.fetchall()
    conn.close()
    if not rows:
        print(f"No group chats with messages found for {args.year}.")
        return

    print(f"{'ID':>5}  {'Members':>7}  {str(args.year)+' Msgs':>10}  {'All Msgs':>9}  {'Span':<23}  Name")
    print("-" * 84)
    for chat_id, name, members, total_msgs, year_msgs, first_day, last_day in rows:
        span = f"{first_day or '?'}..{last_day or '?'}"
        print(f"{chat_id:>5}  {members:>7}  {year_msgs:>10,}  {total_msgs:>9,}  {span:<23}  {name}")


if __name__ == "__main__":
    main()
