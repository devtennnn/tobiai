# ការរៀបចំ TOB AI សម្រាប់ម្ចាស់

កុំផ្ញើ key, token ឬពាក្យសម្ងាត់ក្នុង chat។ បញ្ចូលវាផ្ទាល់ក្នុង dashboard ឬពេល terminal សួរ។ បង្កើតធនធាន **ថ្មី** សម្រាប់ TOB AI ប៉ុណ្ណោះ កុំប្រើរួមជាមួយ app ផ្សេង។

| លំដាប់ | ធ្វើអ្វី | ធ្វើនៅណា | ដោះស្រាយអ្វី |
| --- | --- | --- | --- |
| 1 | បើកសិទ្ធិ GitHub App លើ repo `tobiai` | https://github.com/apps/claude/installations/select_target | Push code |
| 2 | ផ្ញើ `TOB-AI-UI.zip` | ក្នុង chat | ផ្ទៀងរូបរាងដើម និង robot ដើម |
| 3 | បង្កើត Supabase project ថ្មី (staging) | supabase.com | Login និងទិន្នន័យ |
| 4 | បង្កើត Hyperdrive, Queues, R2 និងឈ្មោះ domain | Cloudflare | ដាក់ឱ្យដំណើរការ |
| 5 | បង្កើត Gemini API key និងកំណត់កម្រិតចំណាយ | Google AI Studio | ចម្លើយ AI ពិត |
| 6 | បង្កើត bot ថ្មី | @BotFather · [មគ្គុទ្ទេសក៍](telegram-onboarding.md) | Telegram |
| 7 | បង្កើត Meta app ថ្មី ហើយចាប់ផ្តើម Business Verification ឱ្យឆាប់ | developers.facebook.com · [បញ្ជី](meta-review.md) | Messenger |
| 8 | បំពេញឈ្មោះផ្លូវច្បាប់ អ៊ីមែលជំនួយ និង KHQR | `/platform` ក្នុង TOB AI | ទំព័រច្បាប់ និងការទូទាត់ |

ជំហានបច្ចេកទេស និងពាក្យបញ្ជា៖ [operations.md](operations.md)។ ឈ្មោះ secret ទាំងអស់៖ [configuration.md](configuration.md)។

## ដាក់ secret

បង្កើតតម្លៃចៃដន្យ (ចម្លងចូលពេលសួរ)៖

```bash
node -e "console.log(JSON.stringify({1:require('crypto').randomBytes(32).toString('base64')}))"
```
```bash
cd apps/api && npx wrangler secret put CREDENTIAL_KEYS --env staging
```

ធ្វើដូចគ្នាសម្រាប់ `GEMINI_API_KEY`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `MEDIA_SIGNING_KEY`។ រក្សា `CREDENTIAL_KEYS` ក្នុង password manager៖ បើបាត់ Page ទាំងអស់ត្រូវភ្ជាប់ឡើងវិញ។

## ក្លាយជាអ្នកគ្រប់គ្រងប្រព័ន្ធ

បង្កើតគណនីក្នុង app រួចចម្លង User UID ពី Supabase → Authentication → Users ទៅដាក់ក្នុង `PLATFORM_ADMIN_USER_IDS`។ បន្ទាប់មកបើក `/platform`។

## បើកការផ្ញើពិត

1. លំនាំដើម `OUTBOUND_MODE=off` គ្មានសារចេញទេ។
2. ពេលមានអ្នកសាកដែលយល់ព្រម សូមប្រាប់ឈ្មោះគណនី។ ដាក់ `allowlist` និងលេខ chat របស់គេក្នុង `OUTBOUND_ALLOWLIST`។ ការភ្ជាប់ Telegram ក៏ត្រូវដាក់លេខ Telegram របស់ម្ចាស់ក្នុងបញ្ជីនេះដែរ ព្រោះ bot ត្រូវផ្ញើកូដ។
3. ធ្វើតេស្តក្នុង [testing.md](testing.md) រួចទើបសម្រេច `live`។

## KHQR

បើមិនបំពេញព័ត៌មានអ្នកទទួល ប៊ូតុងទិញនៅបិទ ហើយគ្មានការគិតប្រាក់។ គម្រោងបើកតែពេលអ្នកគ្រប់គ្រងប្រព័ន្ធបញ្ចូលលេខយោងពី **កំណត់ត្រាធនាគារ** មិនមែនពីរូបថតអេក្រង់ទេ។
