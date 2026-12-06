# Google setup for the desktop app

Google connections are optional. The app works locally for invoices, expenses, documents and accountant exports without a Google account. Connect Gmail to prepare invoice drafts or collect vendor attachments, Drive to file documents and backups, and Calendar to create reminders. Each feature requires its corresponding permission. Gmail and Drive workflows currently have mocked tests and still need a live end-to-end check.

The app stores Google refresh credentials in the macOS protected credential store inside your existing app user-data folder. App updates keep that folder. Google can still require reauthorisation if you revoke access, change accounts, or a token expires.

## Prepare Google Cloud

1. In Google Cloud Console, create or select a project for this app.
2. Enable the Gmail API, Google Drive API and Google Calendar API for the features you intend to use.
3. Configure the OAuth consent screen. If the app is in external Testing mode, add each Google account you intend to connect as a test user. Google may show an unverified-app warning. In Testing mode refresh tokens for these permissions may expire after seven days; Google controls that policy.
4. Create an OAuth client of type **Desktop app** and download its JSON. In desktop Settings, choose **Import Desktop OAuth JSON**. The app saves the client secret with macOS protected storage. Keep the downloaded JSON private.
5. Tick the Google features the account should allow, choose **Connect another Google account**, sign into the intended account in your browser, and approve only the permissions you want. To add permissions to an existing connected account, tick its previously granted features plus the new feature and reconnect that account.
6. Use the account dropdown for each feature to choose the desired connected account. Repeat the connection process to add another account. The same account can be selected for multiple features.

## Collect vendor invoices

1. In the Gmail account used to receive invoices, create a label such as `Business invoices`.
2. Set up Gmail filters so approved vendors' invoice emails receive that label.
3. In the app, connect this account with **Read Gmail to collect vendor invoices**, and choose it for **Collect vendor invoices**.
4. Enter the exact label name. Optionally enter approved sender email addresses and an earliest date, then save collection settings. Choose **Check Gmail now** to collect immediately.
5. Review imported files in Documents before recording expenses. Matching identical files are skipped. PDF, JPG, PNG and WebP attachments under 10 MB are supported. Emails with invoice links but no file attachments need a separate download.

The Gmail read permission can access the whole mailbox. The app's own code restricts its processing to the chosen label, optional sender list and date. It reads messages without changing labels, archiving, deleting or sending them. Each check paginates through matching messages. The automatic setting checks on startup and every 30 minutes while the desktop app is running. When it is closed or the Mac is off, Gmail retains the messages; the app catches up on its next run. There is no cloud-side collector in this version.

You can connect several Gmail accounts and assign one to **Collect vendor invoices** at a time. To collect from a second account, switch that assignment, check that its mailbox label matches the saved label, then choose **Check Gmail now**.

## File and prepare issued invoices

After confirming an invoice in Revenue, use **Save PDF + JSON to Drive** to file its retained copies under `Business Records Desk/Invoices`. In Proposals, use **Save contract + JSON to Drive** to file the original proposal and the contract JSON, when present. Google Drive retries reuse the reserved file IDs and verify the stored content.

Use **Prepare email** to review the recipient and message, then create the Gmail draft with the original PDF. Retrying opens the earlier draft when it can be located. If Google returns an ambiguous result, check Drafts for the earlier attempt. The app does not send customer email.

## Google Drive backups

Choose an account for **Save PDFs to Drive**. In Settings, **Back up now** creates a consistent SQLite snapshot plus referenced original documents and uploads a ZIP into `Business Records Desk Backups` in that account's Drive. The optional daily check runs while the app is open and catches up on a later run after 24 hours. Backup files are private to the Drive account by default but do not have a separate backup password; protect your Google account and review its sharing settings. Old backups remain in Drive and count toward its storage quota.

The same backup format is available from Settings as a local ZIP. It includes `accounts.sqlite`, the manifest, original documents and retained issued PDFs and JSON. To check a restore, run `python3 scripts/restore_local.py BACKUP.zip NEW_DATA_DIRECTORY`. The restore verifies the database and updates file paths in a new directory. Google credentials are excluded from the ZIP. Older ZIPs that omitted issued copies can only be restored if their referenced files are also available.

## Updating the desktop app

Quit the app before installing a new version. The installer replaces application files, not the app's data or Google credential folder. On first opening a different version, the app creates a local safety backup before it applies database changes. If that backup cannot be made, startup stops without opening the database for migration. The app requires Python 3 for document extraction and these local snapshots. The package is unsigned and not notarised; macOS may require an explicit open override.
