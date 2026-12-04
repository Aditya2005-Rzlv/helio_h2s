# India National Household Travel Survey 2025-26

Turns the unit-level records (NSS 80th round, MoSPI) into the city summary the travel model reads,
`web/data/india/travel_survey_2025_26.json`. The records themselves are not kept in this repository.

    python -I read_records.py <folder with the NHTS80*.TXT files> <work>/agg.json
    python -I summarise_cities.py <work>/agg.json ../../web/data/india/travel_survey_2025_26.json
    (cd ../../web && npx tsx scripts/fit-india-distance.ts --write)

`read_records.py` checks its reading of the fixed-width layout against the published factsheet
(urban workers by main mode, students by main mode, minutes to work). Districts follow the survey's
codes: Delhi is state 07; Mumbai 27/22; Bengaluru 29/18; Chennai 33/02; Hyderabad 36/23; Kolkata 19/16;
Pune 27/25; Ahmedabad 24/07; Jaipur 08/12; Kochi (Ernakulam) 32/08.
