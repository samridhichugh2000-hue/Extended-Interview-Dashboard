# CSM Dashboard Usage API

Returns how much each employee used the CSM Dashboard in a period. Read-only.
One row per employee id you send, with zeros when there was no usage.

**Status:** built and tested on the test database. It is not callable until it is deployed
to production and registered. `566` below is filled in then.

## Request

```
POST https://api.koenig-solutions.com/api/Kites/Operator/common?apikey=<API_ID>&accessToken=<ACCESS_TOKEN>&deviceToken=<DEVICE_TOKEN>
Content-Type: application/json
```

```json
{
  "EmpIds": "EMP0001,EMP0002",
  "FromDate": "2026-11-01",
  "ToDate": "2026-11-30"
}
```

| Key | Required | Description |
|---|---|---|
| `EmpIds` | Yes | Employee ids, `EMPnnnn`. A comma-separated string or a JSON array. At most 500. |
| `FromDate` | No | `YYYY-MM-DD`, inclusive. |
| `ToDate` | No | `YYYY-MM-DD`, inclusive. |

- Send both dates or neither. With neither, you get the previous full calendar month.
- The range can be at most 366 days.
- Keys are case-sensitive.

Tokens come from `POST https://api.koenig-solutions.com/api/Kites/Operator/GetToken` with your API user's
`userName`, `userPassword` and `userRole`. Each `GetToken` call replaces the earlier `deviceToken`, so keep the
pair and call `GetToken` again only after a `403`. Never put credentials or tokens in a chat or a post.

## Response

```json
{ "statuscode": 200, "message": "OK", "content": "[{\"Status\":\"OK\", ... }]" }
```

`content` is a JSON **string**: parse it a second time to get the rows.

The sample below is made up, not real data:

```json
[
  {
    "Status": "OK",
    "EmpId": "EMP0001",
    "Name": "Sample Person",
    "ManagerEmpId": "EMP0009",
    "Manager": "Sample Manager",
    "PeriodFrom": "2026-11-01",
    "PeriodTo": "2026-11-30",
    "DaysOpened": 14,
    "Opens": 31,
    "LastOpened": "2026-11-29 16:20",
    "TabCardClicks": 42,
    "DistinctFeatures": 11,
    "ClicksRecorded": 1,
    "ClicksFrom": null,
    "RefreshedOn": "2026-12-16 18:30"
  },
  {
    "Status": "OK",
    "EmpId": "EMP0002",
    "Name": "Sample Person Two",
    "ManagerEmpId": "EMP0009",
    "Manager": "Sample Manager",
    "PeriodFrom": "2026-11-01",
    "PeriodTo": "2026-11-30",
    "DaysOpened": 0,
    "Opens": 0,
    "LastOpened": null,
    "TabCardClicks": 0,
    "DistinctFeatures": 0,
    "ClicksRecorded": 1,
    "ClicksFrom": null,
    "RefreshedOn": "2026-12-16 18:30"
  }
]
```

| Field | Description |
|---|---|
| `EmpId` | `EMP` + number without leading zeros (`EMP58`). Join on this. |
| `Name`, `Manager`, `ManagerEmpId` | From payroll. The manager is the current one, not the one during the period. |
| `DaysOpened` | Days on which the dashboard was opened at least once. |
| `Opens` | Page loads. A refresh counts as another open, so `DaysOpened` is the steadier measure. |
| `LastOpened` | Last open **within the period**, IST. Null if none. |
| `TabCardClicks` | Clicks on the dashboard's tabs and cards. Clicks on buttons inside them are not counted. |
| `DistinctFeatures` | How many different tabs and cards were clicked. |
| `ClicksRecorded` | `0` = the whole period is before 29 Jul 2026, when click logging began: both click fields are null, not zero. |
| `ClicksFrom` | `2026-07-29` when the period starts before that date: clicks are counted only from then. Otherwise null. |
| `RefreshedOn` | When the row was calculated, IST. Data is live. |

- An employee with several RMS logins gets one row with the usage added together.
- Usage before an employee's joining date is left out, because RMS re-assigns old user ids to new joiners.
- Minutes active and sessions are not logged, so they cannot be given. Please don't derive minutes from opens.

## Status values

| `Status` | Meaning |
|---|---|
| `OK` | Normal row. |
| `EMP_NOT_FOUND` | No employee with this id. All numbers are null. |
| `INVALID_EMPID` | Not in `EMPnnnn` format. |

For a bad request you get one row only, with one of these:

| `Status` | Meaning |
|---|---|
| `EMPIDS_REQUIRED` | `EmpIds` is missing, empty, or the key has the wrong case. |
| `TOO_MANY_IDS` | More than 500 ids. |
| `DATE_PAIR_REQUIRED` | Only one of the two dates was sent. |
| `INVALID_DATE` | Not `YYYY-MM-DD`, not a real date, `FromDate` after `ToDate`, or a future `FromDate`. |
| `RANGE_TOO_LARGE` | More than 366 days. |
| `NO_DATA_BEFORE_2026_03_23` | The period ends before the dashboard's first recorded open. |

A blank `content` with `statuscode` 200 means the `apikey` is wrong or switched off.
