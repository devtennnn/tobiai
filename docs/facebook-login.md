# Facebook sign-in and the Page check (beta)

| | Step 1: sign in | Step 2: Page check |
| --- | --- | --- |
| Where | Sign-in page, Settings | Connections, owner only |
| Asks Facebook for | `public_profile` | `pages_show_list`, `pages_manage_metadata`, `pages_messaging` |
| Reads | `me?fields=id,name` | `me/permissions`, `debug_token` (granular scopes), `me/accounts?fields=id,name,tasks`, and `subscribed_apps` and Messenger profile of the Page already connected |
| Stores | App-scoped ID, name | Page names, roles, granted scopes, for 7 days, visible to that person only |
| Never | Creates a duplicate silently, or moves a link between accounts | Changes a connection, subscribes a Page, asks for Page tokens, reads conversations, sends |

## Meta settings (administrator)

1. Add the **Facebook Login** product. Valid OAuth Redirect URI: `<origin>/api/auth/facebook/callback`. Keep Strict Mode, HTTPS and Client OAuth on; Embedded Browser OAuth off.
2. Deauthorize callback: `<origin>/webhooks/facebook/deauthorize`. Data deletion: `<origin>/webhooks/facebook/data-deletion`.
3. The Worker configuration enables `FACEBOOK_LOGIN`. Set it to `off` in the deployment configuration to disable sign-in. `META_APP_ID` is optional: it is otherwise read from the app that owns the Page token.
4. If the app offers only **Facebook Login for Business**, permissions come from configurations: set `META_LOGIN_CONFIG_ID` and `META_PAGES_CONFIG_ID` (user access token type). Meta does not let such a configuration request `public_profile` alone, so step 1 would then show at least one more permission.

## Limits

- Before App Review, only people with a role on the app can use either step. The API does not reveal whether a permission has Advanced Access, so the page says this in words.
- In Facebook's dialog a person can untick Pages. Unticking the connected Page may withdraw access that TOB AI is using; the page warns before leaving.
- Pages owned by a Business Portfolio may be missing, because `business_management` is deliberately not requested.

A check records configuration at that time. It never sends a test message. Missing webhook fields or an inconclusive profile request show as unverified. Inbox access still depends on the existing Page binding, test chat allowlist and response window.

Sources read 2026-12-27: [manual login flow](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow), [Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business), [user accounts](https://developers.facebook.com/docs/graph-api/reference/user/accounts), [debug_token](https://developers.facebook.com/docs/graph-api/reference/debug_token), [Page tasks](https://developers.facebook.com/docs/pages-api/overview), [permissions](https://developers.facebook.com/docs/permissions). Not yet verified against a live login.
