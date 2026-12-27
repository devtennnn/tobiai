# ភ្ជាប់ Telegram Business / Telegram Business onboarding

## ម្ចាស់ប្រព័ន្ធ (ម្តងប៉ុណ្ណោះ)

1. បង្កើត bot **ថ្មី** ក្នុង @BotFather សម្រាប់ TOB AI ប៉ុណ្ណោះ។ កុំប្រើ bot ដែលមាន webhook រួច។
2. ក្នុងការកំណត់ bot បើក **Business Mode** (ឈ្មោះម៉ឺនុយអាចប្តូរ)។
3. ដាក់លេខ bot (លេខមុន `:` ក្នុង token) ក្នុង `tob-resources.json`។ ដាក់ token ដោយ `wrangler secret put` ប៉ុណ្ណោះ កុំផ្ញើក្នុង chat។
4. ពិនិត្យ រួចចុះឈ្មោះ webhook៖

```bash
npx tsx scripts/telegram-webhook.ts staging
```
```bash
npx tsx scripts/telegram-webhook.ts staging --apply
```

Script នឹងឈប់ បើ bot មាន webhook ទៅកន្លែងផ្សេង។

## ម្ចាស់អាជីវកម្ម

1. TOB AI → **ការតភ្ជាប់** → Telegram → **ភ្ជាប់** → បើកតំណ → **Start**។
2. វាយកូដ 6 ខ្ទង់ពី bot ចូលក្នុង TOB AI។
3. Telegram → Settings → **Telegram Business → Chatbots** → វាយឈ្មោះ bot។ ជ្រើសឆាតដែលអនុញ្ញាត ហើយបើកសិទ្ធិ **Reply to messages**។
4. ទំព័រការតភ្ជាប់ត្រូវបង្ហាញ «ដំណើរការ»។ ចុច **ពិនិត្យ**។

TOB AI មិនសុំលេខកូដចូល Telegram, 2FA ឬពាក្យសម្ងាត់ទេ។ បើនរណាម្នាក់សុំ នោះជាការបោក។

## Behaviour

- Replies are possible only in private chats that wrote within the last 24 hours, inside the scope chosen in Telegram, while `can_reply` is granted. TOB AI asks Telegram again before every send.
- Whether an account can use Business features (for example whether Premium is needed) is decided by Telegram; check the current client.
- Disconnecting in TOB AI stops use at once. Also remove the bot in Telegram to stop it receiving messages.
- An ordinary bot chat is **not** offered as a channel: customers would write to the bot, not to the business account.
