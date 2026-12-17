# Full test checklist (step 7.29)

Last full run: 2026-12-16, live site, garage "Shaalan" (3 branches). Repeat the parts a change touches before a big release. Use a test garage, never a real customer.

## 1. Checked by script on the live site

| Part | What was checked | Result |
|---|---|---|
| Roles | Owner, branch manager, all-branches manager, receptionist, mechanic, signed out: every garage route allowed or refused as flow.md 1.1 says | 221 of 221 |
| Staff | Added by phone, one-time link, weak password refused, sign in by phone, sign out, switched off means no sign in | passed |
| Daily work | Customer, cars (km and miles), search, quick service, long job, invoice, discount, part payment, edit, cancel, reissue, PDF, revenue and debts | 49 of 49 |
| Branches | A branch sees only its own customers, cars, visits, invoices, reminders and offers; own customer file per branch; the owner's branch filter | passed |
| Owner app API | First password, sign in, cars, history, invoices, PDF, inbox, offers on and off, password change, garage reset, refresh, sign out, no access to other people's data | 46 of 46 (with messages, reminders, offers) |
| Messages | Ready messages to the app and by email (accepted by the mail service), WhatsApp press logged | passed |
| Reminders | Due-soon list, sent to the app, "last reminded", not seen by another branch | passed |
| Offers | Own branch only, all-branches offer read-only for a branch manager, audience count, not sent before its start | passed, no real send |
| Pages | Every garage page for each role, English and Arabic, computer and phone width; website, terms, privacy, support, delete account | 322 views, no broken page |

The admin was checked live on 2026-12-17: 44 page views (English, Arabic, computer, phone), the Business page and its filters, and the items ticked below. Its API is also covered by the automated tests.

## 2. To do by hand

Admin (`admin.gearva.online`, super admin):

- [x] (2026-12-17) Open the garage "Shaalan": add a service for this garage only. It shows in the garage app after the default services, and not in another garage.
- [x] (2026-12-17) Hide that service. The button goes away. A page that was already open can still save a job with it.
- [x] (2026-12-17) Messages: send one to "Shaalan" only. The banner shows in the garage app, and goes when it is taken down.
- [ ] Messages: the WhatsApp button opens the chat.
- [ ] Garage page: "Reset by WhatsApp" opens the chat with the owner's link (do not open the link unless you want a new password).
- [x] (2026-12-17) Audit log shows what you just did.

Real phone, garage app in the browser:

- [ ] Sign in by phone number. Use the eye button.
- [ ] Open an invoice, "Send by WhatsApp", share the PDF. It arrives as a file.
- [ ] Reminders: "Write a message", WhatsApp. The chat opens with the text.
- [ ] Switch to Arabic and record one service.

Offers (reaches every customer of the branch, so warn them or use a garage with test customers only):

- [ ] Send an offer by app and email. The email arrives; sending again reaches nobody twice.

Owner app (when the Flutter developer has a test build):

- [ ] A push arrives with the app closed, and opens the right page.
- [ ] The inbox, an invoice PDF and an offer open.
