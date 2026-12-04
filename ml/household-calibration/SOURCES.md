# Sources for the household calibration

Every file was fetched on 2026-11-29 over HTTPS without an account, into its own directory under
`raw/` (git-ignored). The files are read as text by `calibrate.py`; nothing in them is executed.
Pages are 1-based positions in the file. Total size: 117.4 MB.

No licence text was read from inside any of these files in this run. All are official publications
of the Government of India (the NFHS report is published for the Ministry of Health and Family
Welfare by IIPS and ICF). The licence column says what is known and no more; confirm reuse terms
with the publisher before redistributing a file. Only figures are used here, with attribution.

| Directory / file | URL | Bytes | SHA-256 | Publisher | Licence |
|---|---|---|---|---|---|
| `hces_2023_24_report/hces_2023_24_report.pdf` | https://mospi.gov.in/sites/default/files/publication_reports/Final_Report_HCES_2023-24L.pdf | 11,737,505 | `368deb9c858dcc71c3bf0e6cad096a31b5b337a724cf92a113637f3302ea268e` | NSSO, Ministry of Statistics and Programme Implementation | Government publication; terms not verified |
| `nfhs5_national_report/nfhs5_fr375.pdf` | https://dhsprogram.com/pubs/pdf/FR375/FR375.pdf | 10,920,570 | `ce1fa5e3c93e5f0019583688e0431c9ec1c2c028b624a4dd76f07c5f5e81128a` | IIPS and ICF for the Ministry of Health and Family Welfare | Published report; terms not verified |
| `nss77_report587/nss77_report587.pdf` | https://mospi.gov.in/sites/default/files/publication_reports/Report_587m_0.pdf | 60,536,852 | `119bbf39626de4a58ec183cf2d327f6a9916116dbe3367570c0952d40f9dcd05` | NSO, Ministry of Statistics and Programme Implementation | Government publication; terms not verified |
| `nss68_report565/nss68_report565.pdf` | https://mospi.gov.in/sites/default/files/publication_reports/report_565_26june2015.pdf | 12,740,324 | `21cbe0e023d57e7f6a139644f5b6c66cd0898145f9f5a2e432b954b38cafd2f0` | NSSO, Ministry of Statistics and Programme Implementation | Government publication; terms not verified |
| `nss66_report547/nss66_report547.pdf` | https://mospi.gov.in/sites/default/files/publication_reports/nss_report_547.pdf | 21,109,144 | `76df47d701f625c98581745cef2832bf5954fd9d467fa9b29399bd2f219b8d10` | NSSO, Ministry of Statistics and Programme Implementation | Government publication; terms not verified |
| `nfsa_about_us/nfsa_about_us.html` | https://www.nfsa.gov.in/portal/AboutUs | 307,911 | `a18c9e87127174006755ec56e6c647d09f452783f146ce18210d96b411633762` | Department of Food and Public Distribution | Government web page; terms not verified |

## What is read from each file

| Source | Table | Page | Figures | Used for |
|---|---|---|---|---|
| HCES 2023-24 (NSS Report 592) | Statement 11R, 11U: percentage break-up of spending by item, with imputation, by State | 129-134 (rural), 135-140 (urban); printed S50-S61 | rows 1-4 (cereal, cereal substitutes, gram, pulses), row 15 (food), row 32 (total) | grain share of the food budget; food share of spending |
| HCES 2023-24 | Statement 10R, 10U: the same break-up in rupees | 117-122, 123-128; printed S38-S49 | rows 15 and 32 | food spending per person; cross-check of Statement 11 |
| HCES 2023-24 | Statement 13R, 13U: spending per person by household type, with imputation | 143, 144; printed S64, S65 | rural cols 2 (self-employed in agriculture), 6 (casual labour in agriculture), 9 (all); urban col 6 (all) | food budget of farm and labour groups; cross-check of Statement 10 |
| HCES 2023-24 | Statement 2U: spending per person over 12 fractile classes, urban | 82; printed S3 | all 13 columns | food budget of the urban poor (lowest 30%) and other urban people |
| NFHS-5 India report | Table 2.14 Household composition | 86; printed 50 | mean household size: urban, rural, total | household size |
| NFHS-5 India report | Table 10.2 Nutritional status of children by state/union territory | 427-429; printed 391-393 | weight-for-age below -2 SD | underweight fall-back, by State |
| NSS Report 587 (77th round) | Statement 1.1 and 1.1.1: agricultural and non-agricultural households | 75, 130; printed 45, 98 | counts and percentage agricultural, by State | farm share of rural people |
| NSS Report 587 | Statement 1.3 (all social groups): agricultural households by size class of land possessed | 77; printed 47 | col 2 | weights for the income shares |
| NSS Report 587 | Statement 5.1B: monthly income by source per agricultural household, by size class | 116; printed 86 | cols 2, 4, 7 | crop share of farm income, up to 2 ha and above |
| NSS Report 587 | Statement 2.9: operational holdings by size category | 88; printed 58 | col 2 (2018-19) | small and marginal fall-back |
| NSS Report 565 (68th round) | Statement 7-A: consumption from home produce in rural India | 36; printed 25 | col 3 (2011-12), total cereals and total pulses | check on own-grown share |
| NSS Report 547 (66th round) | Table S2: perceived food adequacy, major States | 23; printed 14 | cols 3-5, 7, rural and urban | target for the threshold fit |
| NFSA portal | "Percentage coverage Based on 2011-12 NSSO data" | the one table on the page | rural and urban coverage by State | ration use by group |

## Fetched, checked and not used

- NSS Report 547 is a scanned report with a text layer. Table S2 was used only after its all-India
  lines matched Table S1 on the previous page (rural 9 + 2, urban 3 + 0 per 1000) and its State
  figures matched the report's own prose (paragraphs 3.2.2 to 3.2.6).
- NSS Report 587, Statement 5.1A (income on the paid-out-expenses basis, page 114): the text layer
  loses the last rows, so Statement 5.1B on page 116 is used instead.
- NFHS-5 Table 2.12 (page 83) gives households with a BPL card. It predates the Act's coverage and
  is a different thing from drawing rations, so it is not used.

## Tried and not reachable without weakening a check or signing in

- `rchiips.org` (NFHS-5 State fact sheets): the server's certificate did not verify. Not fetched.
- `agcensus.nic.in` (Agricultural Census 2015-16 tables): connection timed out.
- `microdata.gov.in`: report downloads lead to a sign-in page. Not used.
