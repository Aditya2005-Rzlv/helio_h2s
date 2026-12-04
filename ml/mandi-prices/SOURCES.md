# Sources for the cereal price response

Downloaded files live under `raw/`, one directory per file, and are not committed. They are
read as data only (`python -I`); nothing in them is executed.

## Used

| File | Source URL | Fetched | Bytes | SHA-256 |
|---|---|---|---|---|
| `raw/wfp_food_prices_ind/wfp_food_prices_ind.csv` | https://data.humdata.org/dataset/dc663585-4b6f-46ae-a6d6-b2f3e4ea32b5/resource/3b1ff071-6b01-4998-aa62-2f3efb5d4888/download/wfp_food_prices_ind.csv | 2026-11-29 | 25865442 | `b9a197bc7cb5fa72342c960721057ecb308e0d8d1944cd616b2f8be1d2f06fe9` |
| `raw/wfp_markets_ind/wfp_markets_ind.csv` | https://data.humdata.org/dataset/dc663585-4b6f-46ae-a6d6-b2f3e4ea32b5/resource/a8fed7ab-5e3f-4f1f-86ec-5ef0a92ad1be/download/wfp_markets_ind.csv | 2026-11-29 | 8856 | `83f6cbe7144376bb792f3e1251a8752ba2b08c7e183f4a5ac4bdbc5be093f46c` |
| `raw/hdx_metadata/package_show.json` | https://data.humdata.org/api/3/action/package_show?id=wfp-food-prices-for-india | 2026-11-29 | 33445 | `c4f3eacac41357268cc9d5b06c35dcc59934eb1cd120cdd2d902c27f94e46032` |

Dataset: "India - Food Prices", World Food Programme, published on the Humanitarian Data Exchange
(https://data.humdata.org/dataset/wfp-food-prices-for-india). Last modified upstream 2026-11-05.

Origin, as stated in the dataset metadata: Department of Consumer Affairs (Price Monitoring
Division), Ministry of Consumer Affairs, Food and Public Distribution, Government of India, via
FAO GIEWS FPMA.

Licence, as stated in the dataset metadata: Creative Commons Attribution for Intergovernmental
Organisations (CC BY-IGO 3.0), http://creativecommons.org/licenses/by/3.0/igo/legalcode.
Attribution is required; redistribution is allowed. No account, key or form was needed.

What it holds for cereals: monthly retail prices of rice and wheat (INR per kg) at government
price reporting centres, 1994-01 to 2023-07 (17 to 18 centres until 2010, 43 to 57 in 2011 to
2019, 110 to 167 from 2020), then five zone averages only to 2026-10. Wholesale rice and wheat
(INR per 100 kg) for four cities only (Chennai, Delhi, Mumbai, Patna), 2000-01 to 2020-10.

It is not mandi (wholesale yard) data. No mandi-level source could be fetched without an account.

## Tried and not used

| Source | What happened (2026-11-29) |
|---|---|
| Agmarknet, https://agmarknet.gov.in/ | HTTP 403 to a plain request. Not pursued. |
| data.gov.in mandi price datasets, https://www.data.gov.in/ | Catalogue pages returned HTTP 503; `api.data.gov.in` refused the connection. The API needs a registered key in any case. Not pursued. |
| CEDA (Ashoka) Agmarknet portal, https://agmarknet.ceda.ashoka.edu.in/ | Page loads. The page script shows data download goes through an e-mail one-time-password sign-in. Skipped: needs registration. The chart endpoints behind the page were not called. |
| CEDA daily food prices, https://dca.ceda.ashoka.edu.in/ | No response. |
| Directorate of Economics and Statistics, "Agricultural Prices in India" (desagri.gov.in) | Annual PDFs only; the one link tried gave no response. Not pursued. |
