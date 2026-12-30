# HR

Use this reference for employees, their family members, contracts, documents to renew, and the Saudi checks: Qiwa status, wages against GOSI's list, and wage protection files (WPS, Mudad).

HR needs a browser login (`repzo auth login`), the HR add-on, and an HR permission in the person's role. API keys can't use it. There are two scopes: `hr` for people, and `hr_payroll` for `gosi` and `wage-files`, which show pay. A login made before HR was added has neither: run `repzo auth login` again.

Employees are not team members (`repzo metadata users`) or contacts. Someone can be an employee without a Workstation login.

## Private numbers

ID numbers, passports and IBANs can be sent, and only their last 4 characters ever come back (`idNumberLast4`, `passportNumberLast4`, `ibanLast4`). There is no way to read a full one. Put them in a file (`--data @employee.json`), never on the command line, and don't repeat them in an answer.

`detailsHidden: true` on an employee means the person's role doesn't show private details (birth date, address, emergency contact, bank, ID and passport, country details, custom properties). They come back empty: say they are hidden, not missing, and don't fill them in.

## Start with the company

```bash
repzo hr companies list
repzo hr employees fields --query entityId=ENTITY_ID
```

Most commands are about one company and need `--query entityId=ENTITY_ID`; only `employees list` covers every company without it. With several companies, ask which one, or run the command for each.

`governmentChecks` on a company says what works there: `gosi`, `qiwa` and `wage_file` in Saudi Arabia, nothing elsewhere (`409`, `not_saudi`). `employees fields` lists what else an employee can hold: `countryFacts` (the GOSI number, for example) and the workspace's own `customProperties`.

## Employees

```bash
repzo hr employees list --query entityId=ENTITY_ID --query status=active --query q=omar
repzo hr employees create --data @employee.json --dry-run
repzo hr employees update EMPLOYEE_ID --data '{"jobTitle":"Lead driver","effectiveDate":"2027-01-01"}' --dry-run
repzo hr employees end EMPLOYEE_ID --data '{"terminationDate":"2027-01-31","terminationReason":"Resigned"}' --dry-run
```

- `create` needs `entityId`, `firstName` and `lastName`. No email is sent. The first contract is made from the hire date and contract fields.
- Someone who leaves is **ended**, not deleted. `end` cancels their time off after that day; `reactivate` brings them back, but not the time off. `delete` is only for a record added by mistake.
- Salaries, invitations to My HR and final settlements are set in the app.

Family: `hr family list|add EMPLOYEE_ID`, `hr family update|remove FAMILY_MEMBER_ID`.

## Contracts and Qiwa

```bash
repzo hr contracts list EMPLOYEE_ID
repzo hr contracts add EMPLOYEE_ID --data '{"contractType":"fixed_term","startDate":"2027-02-01","endDate":"2028-01-31"}' --dry-run
repzo hr qiwa list --query entityId=ENTITY_ID --query status=not_sent
repzo hr qiwa set-status --query entityId=ENTITY_ID --data '{"contractIds":["CONTRACT_ID"],"status":"authenticated"}' --dry-run
```

`contracts add` is how a contract is renewed: the one before it ends the day before. The Qiwa status is a note the company keeps: `not_sent`, `waiting`, `authenticated`, `rejected`, `no_response` (cancelled because the employee never answered), `canceled` or `ended`. Nothing is sent to Qiwa. Checking a file exported from Qiwa or Muqeem is done in the web app, under HR, Reports.

## Documents to renew

`repzo hr documents expiring --query entityId=ENTITY_ID --query state=soon` lists Iqamas, IDs, passports and other papers, soonest first. A negative `daysLeft` means the date has passed.

## GOSI and wage files

```bash
repzo hr gosi compare --query entityId=ENTITY_ID --query show=different
repzo hr gosi set-list --query entityId=ENTITY_ID --data @gosi-list.json --dry-run
repzo hr wage-files list --query entityId=ENTITY_ID --query state=waiting
repzo hr wage-files check PAY_RUN_ID
repzo hr wage-files mark-uploaded PAY_RUN_ID --data '{"uploaded":true}' --dry-run
```

- `gosi set-list` takes the list downloaded from GOSI as rows: `{"name":"December 2026","people":[{"idNumber":"…","name":"…","wage":10000}]}`. It **replaces the company's whole list**, so send everyone. One bad line refuses all of it. It also needs permission to manage employees (`403`, `gosi_list_needs_employees`), because the list holds full ID numbers. GOSI itself is never changed.
- `wage-files check` lists what stops the file (`block`) and what a bank or Mudad may send back (`warn`).
- `mark-uploaded` only records that a person uploaded the file. Never send it unless the user says they did.
- Calculating, approving, reopening and paying a pay run stay in the app, and so does downloading the wage file.
