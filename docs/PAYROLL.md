# Paystubs, direct deposit and guest tips

**Read this first.** If Paychex (or anyone else) runs your payroll today, keep
issuing pay there until you deliberately switch. Running both pays and reports
people twice. Have your accountant check the first payroll against a real one
before anybody is paid from it.

## What the app does, and what it doesn't

| Does | Doesn't |
|---|---|
| Turns the approved timesheet into paystubs, with California daily, weekly and seventh-day overtime | Calculate **federal and California income tax** — you enter those per person |
| Works out Social Security, Medicare and California SDI, with yearly caps and year-to-date totals | File or pay any tax (941, DE 9, W-2, unemployment, the employer's share) |
| Makes a PDF paystub with the items California Labor Code §226 lists | Track **sick leave balances**, which California also requires in writing each payday |
| Makes the direct deposit file your bank takes | Move money. Nothing is paid until you upload that file |

It is built for W-2 employees with one hourly rate each. Someone paid two rates,
a salary, or as a 1099 contractor doesn't fit. A bonus that was *promised*
(for attendance or output, say) can raise the overtime rate under California
law, and the app does not work that out. Ask your accountant about those.

Tax rates are stored by year in `server/lib/payroll.js` (2026 and 2027 are in).
A pay date in a year without rates is refused rather than guessed, so add the
new year's numbers each December.

## Setting up

1. Set **`APP_TZ`** to `America/Los_Angeles` on the server. It decides which day a
   shift belongs to, and so what is overtime.
2. Set **`PAYROLL_AES_KEY`** on the server to 64 random hex characters and keep a copy
   somewhere safe. Bank numbers are encrypted with it; lose it and people re-enter them.

   ```bash
   openssl rand -hex 32
   ```

3. In **Payroll → Company details**, enter the legal name and address.
4. Enter each person's hourly rate.
5. Start with the first payroll of a calendar year. Year-to-date totals begin at
   the first payroll issued here, and earlier pay can't be entered.

## Each pay period

1. Approve the timesheet and answer every hours request. A payroll won't start
   while a punch is running or anything is unapproved.
2. **Payroll → Start a payroll**, choose the period and pay date.
3. Open each person: enter federal and California withholding, plus any bonus,
   meal or rest premium, reimbursement or deduction. Tips people logged are
   added for them: taxed, but not paid a second time.
4. **Issue paystubs.** They are locked and everyone is notified. To fix a
   mistake, void it (latest first) and run the period again.

## Direct deposit

Your bank has to switch on **ACH origination** (often called "ACH credits" or
"NACHA upload") for your business account. That usually means an application, a
limit and a fee. They give you the four values asked for under **Payroll →
Company bank**. Ask them to test a file before the first real one.

1. Each person adds their account in **My Pay**, confirmed with their PIN.
2. An admin confirms it with them **in person or by phone**, then taps Confirm. Fake
   "my bank changed" requests are a common payroll scam, so any change goes
   back to waiting and alerts both the person and the admins.
3. After issuing, **Download direct deposit file** and upload it at your bank, about
   two business days before pay day.
4. Delete the file from your computer. It holds full account numbers.

Uploading a file twice pays everyone twice, so the app warns before a second copy.
Anyone without a confirmed account is paid by check.

## Guest tips with Venmo

Off until an admin turns it on in **Tips**. Each person adds their Venmo username
there and gets a QR code. Opening a job on the schedule gives one code for the
whole crew who accepted it; it stops working three days after the job.

- Guests need no app and no account here. They pick an amount, Venmo opens, and
  they confirm. They see first names and Venmo usernames, nothing else.
- Money goes straight from guest to worker. The company never holds it.
- Venmo doesn't tell the app when a personal payment happens, so people write
  down what they received under **Tips**. Those are taxable wages.
- Venmo personal accounts have rules about payments for work. Check Venmo's
  current terms, or have people use a Venmo business profile.

Set **`PUBLIC_URL`** (like `https://jobs.yourcompany.com`) if codes should always use one
address. Pooled or split tips would need a company Venmo or PayPal business
account collecting the money, and then paying it out through payroll.
