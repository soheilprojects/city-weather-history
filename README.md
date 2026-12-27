# City weather history

Daily mean temperature (°C), precipitation (mm) and sunshine duration (seconds) since 1940 for
national capitals and other major cities. A GitHub Action adds up to 14 cities a day until all are saved.

`data/capitals/<slug>.json` is `{ first, last, temp, rain, sun }`; day 0 is January 1 of `first`.

Data by [Open-Meteo.com](https://open-meteo.com/), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
