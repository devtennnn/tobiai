# TOB AI sign-in on Cloudflare D1

The login and signup routes share a passwordless flow. Use a previously linked method first, then link another method in Settings while signed in. Unrecognized verified identities create new accounts. An existing address on another provider requires an explicit link. Google identities use the stable Google subject. Email addresses are trimmed and lowercased. There is no automatic linking by address.

## Worker configuration

Set in the production runtime variables of the existing TOB Worker. Use the secrets type for credentials. Never add credentials to a Vite build or to Git.

| Variable | Type | Value |
| --- | --- | --- |
| GOOGLE_CLIENT_ID | Text | Web application client ID from Google Auth Platform |
| GOOGLE_CLIENT_SECRET | Secret | Corresponding client secret |
| AUTH_EMAIL_FROM | Text | TOB AI sender on a verified Resend domain |
| RESEND_API_KEY | Secret | Sending-only key restricted to that domain |

Register the exact redirect URI for the current Worker in Google Auth Platform.

    https://tob-ai-beta.limchilong-kh.workers.dev/api/auth/google/callback

For a custom hostname register its own URI before switching. Configure the consent audience and any Google test users. Authorize only openid and email. Verify the sender domain in Resend. Set sending limits and monitor errors. Redeploy and check /api/auth/providers for enabled methods. Its flags indicate configuration presence only.

## Validation

- Use a test account and link from /app/settings. Sign out and sign back in using the new method. Check that the original workspace returns.
- Test canceling Google and entering a wrong, expired or previously used email code. Email verification must finish in the requesting browser within ten minutes.
- Keep legacy key access for existing owners. Key signup remains a fallback when neither new provider is configured. Facebook credentials and webhook settings are separate.
- The Worker creates identities and auth_challenges on first use. Both are isolated from workspace data. No Google tokens or plain verification codes are stored in D1. Removing credentials disables that provider and can lock out users who only have that method.
