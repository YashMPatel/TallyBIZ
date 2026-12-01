# TallyBIZ ERP — Master Workflow & Upgrade Roadmap

## Phase 1: Division Hub (3 Separate Buttons), Cash/Bank Register & Live Notifications
- [x] Split mixed request modal into 3 dedicated buttons across HO, Trading & Factory:
  1. `+ Salary & Wages`
  2. `+ Expense` (Categorized: Machine Maintenance, Electricity/Utility, Transport/Freight, Tea/Snacks, Stationery/Internet, Petty Cash Top-Up)
  3. `Cash & Bank Transfer` (Bank Cash Withdrawal, Cash Deposit to Bank, HO-to-Division Transfer, Bank-to-Bank Transfer with auto GL posting)
- [x] Top Header Live Notification Bell (`🔔`) for HO & All Divisions with 1-Click `Pay via Bank Transfer` / `Pay via Cash`.

## Phase 2: Worker/Staff Master, Salary Calculator & Bilingual Salary Slip
- [ ] Employee/Worker Master with Division tag, Pay Type (`Per Day` / `Monthly`), Rate, PT, ESIC, PF.
- [ ] Division-filtered Salary Sheet with Present Days (Bharela Divas), OT, and automatic Petty Cash Advance (Upad) deduction.
- [ ] Professional English `Salary Slip` PDF + 1-Click WhatsApp share on payout.

## Phase 3: Direct Party WhatsApp & Email Sharing (Selling & Buying)
- [ ] Selling: 1-Click WhatsApp & Email share on Sales Invoices, Proforma Invoices & Credit Notes (auto-filled Customer mobile/email).
- [ ] Buying: 1-Click WhatsApp & Email share on Purchase Orders, Purchase Bills & Debit Notes (auto-filled Supplier mobile/email).

## Phase 4: Buying Print Net Weight & End-to-End Tally Verification
- [ ] Purchase Bill print layout with per-unit weight & left-aligned `Total Net Weight (Kg)`.
- [ ] Verify Trial Balance, Cash/Bank Ledger, Stock Ledger & Maker-Checker approvals before Git Push.
