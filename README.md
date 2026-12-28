# Dalal Steel In & Out

A gate movement register for company items entering and leaving the site, including samples returning. Security logs inbound and outbound movements, managers view records, and administrators view the overview and create employee accounts.

## How sign-in works

Staff sign in with an **employee ID and password**. The app does not use email addresses for authentication. The Worker verifies a salted PBKDF2-SHA-256 password hash (100,000 iterations) in D1 and issues an eight-hour, HttpOnly session cookie. Five incorrect attempts lock that employee account for 15 minutes; repeated requests from one IP are also temporarily throttled. Role checks happen in the Worker, not just in the frontend.

An administrator can create staff accounts, assign security/manager/admin roles, and reset an employee's password from **Create user**. Resetting a password signs that employee out of all sessions; the administrator needs the employee ID but cannot view the account list or deactivate accounts. Administrators cannot log movements or edit/delete records. Passwords must be at least 12 characters and are never shown again after account creation or reset. Each staff member should use their own employee ID; do not share accounts.

The first administrator is created through a one-time bootstrap setup key. Set the Worker secret before deployment, create the initial admin through the setup form, then delete the secret. Account deactivation is not available in the app; keep administrator credentials secure.

## Cloudflare resources

- **Worker:** handles the `/api/*` backend and accesses D1/R2.
- **D1:** movement records, employee accounts, password hashes, and session records.
- **R2:** private item, gate-pass, waybill/invoice, and return photos. Photos are served through authenticated Worker endpoints; do not make the bucket public.

**D1 and R2 are not linked directly.** The Worker is bound to both: `DB` points to the D1 database and `PHOTOS` points to the `dalal` R2 bucket. When a photo is uploaded, the Worker stores its bytes in R2 and saves only its object key in D1. When a record is viewed, the Worker reads the key from D1 and fetches the photo from R2.

### Hosting the frontend on Vercel

Vercel can host the static frontend while the Cloudflare Worker, D1 database, and R2 photo bucket remain the backend. The checked-in `vercel.json` forwards `/api/*` requests through Vercel to the Worker so browser sign-in cookies stay on the frontend's origin. The Vercel deployment excludes Worker source and migration files.

Deploy the project root with `npx vercel --prod`. If prompted, use the project root (`.`) and no build command; this is a static HTML/CSS/JavaScript app. After Vercel assigns the production URL, allow that exact origin in `cloudflare/wrangler.jsonc`:

```jsonc
"vars": {
  "APP_ORIGIN": "https://your-project.vercel.app"
}
```

Then run `npm run deploy` from the project root to update the Worker. Set `APP_ORIGIN` to the canonical production URL only, not a wildcard or preview URL. If the Vercel production domain changes, update the value and redeploy the Worker.

For items going out, the record includes who took the item, who signed and authorized the gate pass, and the security officer who entered it. For items coming in, security records the received date, an optional supplier or delivery driver, and required photos of the waybill/invoice and item; no gate pass or sample-return fields are used. A project name can be added to either direction; it is optional and searchable in the dashboard. The security officer's name is editable; the authenticated account is also retained separately for the audit trail. Each sample return is saved on the **same outbound movement record**. Its return date, receiver, and R2 photo key stay with the original gate-pass and item-photo keys.

The dashboard supports searching and filtering by direction, project, date range, and movement status. Users can switch between light and dark themes; their selection is saved in that browser.

Migration `0005_inbound_movements.sql` adds the direction and optional sender fields; existing records remain outbound. For this update, apply the remote migration before deploying the Worker:

```sh
npm run db:remote
npm run deploy
```

## One-time setup

You will need a Cloudflare account. **You do not have to buy a domain.** A deployed Worker can use its `workers.dev` address. A custom company domain such as `gate.example.com` is optional. If you choose one, it must be in an active Cloudflare DNS zone; see Cloudflare's [domain setup guide](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/).

### 1. Install Wrangler and connect this project

Open a terminal in this project folder and run:

```sh
npm install
npx wrangler login
```

Approve Wrangler's sign-in in your browser. This connects deployment commands to your Cloudflare account; it is separate from the sign-in that app users will use.

### 2. Create D1 and connect your R2 bucket

```sh
npx wrangler d1 create dalal-steel-in-out
npx wrangler r2 bucket list
```

The R2 command lists buckets in the Cloudflare account Wrangler is connected to. Since you already created the `dalal` bucket, **do not create another one**. The project config now points `bucket_name` to `dalal`. Keep the binding named `PHOTOS`; the Worker uses that binding to access R2. You do not need to make the bucket public or put R2 credentials in the frontend.

Copy the D1 `database_id` (a UUID) from the first command into `cloudflare/wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`. That config file connects both resources to the Worker:

```jsonc
"d1_databases": [{ "binding": "DB", "database_id": "YOUR-D1-UUID" }],
"r2_buckets": [{ "binding": "PHOTOS", "bucket_name": "dalal" }]
```

Keep the binding names `DB` and `PHOTOS`; they must match the names used by the Worker code. Deploying with Wrangler applies these bindings to the Worker. There is no separate “connect D1 to R2” action in the Cloudflare dashboard.

Apply all database migrations to the **remote** database:

```sh
npm run db:remote
```

### 3. Choose the app address (custom domain optional)

You can use the `workers.dev` address from the deploy output—no custom domain setup is required. If you want a company-branded address instead, open **Workers & Pages**, select `dalal-steel-in-out`, then go to **Settings → Domains & Routes → Add → Custom Domain**. Add a hostname such as `gate.example.com`. Cloudflare creates the DNS record and certificate. See [Worker custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

### 4. Configure the first administrator and deploy

Generate a one-time key and save it somewhere secure:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler secret put BOOTSTRAP_TOKEN --config cloudflare/wrangler.jsonc
```

Paste the generated key when Wrangler prompts for the secret. Then deploy:

```sh
npm run deploy
```

Open the deployed Worker URL. The first-visit setup form asks for the one-time key, the initial admin's employee ID and name, and a password of at least 12 characters. After the first admin is created, remove the bootstrap secret:

```sh
npx wrangler secret delete BOOTSTRAP_TOKEN --config cloudflare/wrangler.jsonc
```

Do not enable **Protect this Worker behind Access** for this app; that would add Cloudflare's separate sign-in in front of the employee ID form. If Access protection was enabled earlier, disable it for this Worker.

### 5. Add staff and test

Sign in as the initial admin and open **Create user** to add employee accounts or reset an employee password. Assign the appropriate role and give the employee their initial password or reset password through a secure channel. There is no email-based recovery; provide the employee ID to identify the account to reset.

Test the production hostname with one account for each role:

- Security can log items in with waybill/invoice and item photos, log items out with gate-pass and item photos, and record sample returns. Security cannot edit movement details or delete movements.
- Security can add an append-only correction note to a record; the note records the officer and time and is visible in the record history. The original entry stays unchanged.
- Security can void and replace only entries they logged. A required reason, officer, timestamp, and link to the replacement are retained; voided entries remain in the Voided filter and are excluded from active totals. Returned samples keep their return details on the replacement.
- A different security officer, manager, or admin cannot void/replace someone else's entry; no role can hard-delete a movement.
- Manager can view, search, and filter records, but cannot make changes.
- Admin can view the overview, create employee accounts, and reset passwords by employee ID. Admin cannot create or return movements, upload movement photos, add correction notes, view the employee account list, deactivate accounts, void/replace, or edit/delete records.
- An incorrect password is rejected and repeated failures lock the account temporarily.
- A manager cannot create, return, edit, delete, or void/replace movements.

Do not use real company records until all role checks, photo uploads, and return flows pass. Keep the R2 bucket private.

## Local development

Run `npm run dev` for local Worker/frontend changes. Apply migrations locally with `npm run db:local`. Set a local-only `BOOTSTRAP_TOKEN` in an untracked `.dev.vars` file to create the first local administrator; never commit that file or use the production bootstrap key locally.

## Roles

- **Security:** log items in and out, record sample returns, append correction notes, and void/replace their own movement entries. They cannot hard-delete records.
- **Manager:** view and search entries.
- **Admin:** view the overview, create employee accounts, and reset employee passwords.

Role checks live in the Worker. Hiding buttons in the frontend only improves the user experience; it is not the security boundary.

## Good next improvements

1. **Extend the audit trail.** Record the employee ID and timestamp for sample returns and account password resets as well as correction notes.
2. **Automate tests and staging.** Test the role matrix, password/session flows, date rules, and photo upload/return flows before each production deploy.
3. **Plan recovery and cleanup.** Set up D1 backups and a process for orphaned R2 photos left behind if an upload succeeds but a record save fails.
4. **Add operational features.** Overdue alerts, CSV export, filters by date or site, and a gate-pass/reference number can make the register more useful.
5. **Paginate as the register grows.** The current dashboard fetches the complete entry list and filters it in the browser; this is fine for a small register but should become server-side search and pagination over time.
