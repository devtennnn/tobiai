# Meta app: setup, review checklist and walkthrough

## Create (owner)

1. At developers.facebook.com create a **new Business app** for TOB AI only. Add Messenger and Facebook Login for Business.
2. Login configuration: Page asset access with `pages_messaging`, `pages_show_list`, `pages_manage_metadata` and `business_management` (Meta lists it as a dependency of the first two; say so in the review). Meta's overview also lists `pages_read_engagement`; TOB AI makes no call that needs it, so add it only if Meta's form requires it. Copy the configuration id to `META_CONFIG_ID`. The person connecting needs the MESSAGING and MODERATE tasks on the Page.
3. Valid OAuth redirect: `<origin>/api/oauth/meta/callback`
4. Webhook callback: `<origin>/webhooks/meta`, object **Page**, fields `messages, messaging_postbacks, message_echoes, message_deliveries, message_reads, message_edits`
5. Deauthorize: `<origin>/webhooks/meta/deauthorize` · Data deletion: `<origin>/webhooks/meta/data-deletion` · Privacy: `<origin>/privacy` · Terms: `<origin>/terms`
6. Put the app id in `tob-resources.json`.

## Two different stages

- **Testing:** people with a role on the app, using Pages they manage. Enough for the live acceptance test.
- **Other businesses:** needs Advanced Access, App Review and Business Verification. Do not onboard outside merchants before approval.

## Checklist

- [ ] Business verification submitted · [ ] legal name, contact and address filled in at `/platform`
- [ ] Privacy, terms and deletion pages reviewed and public · [ ] app icon and category
- [ ] Test login for the reviewer with a sample business (create it just for review)
- [ ] One recorded walkthrough per permission · [ ] at least one successful test call per permission

## Walkthrough script

1. Sign in, open **Connections**, press **Connect** under Facebook. Show the consent screen. (`pages_show_list`)
2. Choose a test Page. Show it as Active and press **Check**. "TOB AI subscribes this Page to message webhooks." (`pages_manage_metadata`)
3. From another account, message the Page. Show it arriving in **Inbox**.
4. Show the AI draft, edit it, press **Send draft**. Show it in Messenger. (`pages_messaging`)
5. Press **Take over**, send another customer message, and show that the AI stays silent.
6. Show a chat older than 24 hours with sending disabled.
7. Disconnect, then show the data-deletion page.
