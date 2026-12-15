# Voluntary survey

The website and the desktop dialog use the same fixed options in
`docs/assets/strata-survey.json` in the Strata client repository. No sign-in is
required. Only the explicit send action posts the selected answers and channel
to `POST /v1/survey`. Support requests go through a separate endpoint.

The aggregate table is private. There is no public read route. All dates in a
row denote the Monday of the submission week in UTC. The time since first
download and the number of days used in the last seven days are self-reported.
People who have never opened the application have zero days of use.

Use a read-only database session to review totals. Always sum the counter.
Keep channels separate because an in-app invitation selects for active users.
Exclude the current week for comparisons of complete weeks.

```sql
SELECT week, channel, period,
       SUM(count) AS answers,
       SUM(CASE WHEN stage IN ('tried','completed') THEN count ELSE 0 END) AS opened,
       SUM(CASE WHEN stage = 'completed' THEN count ELSE 0 END) AS finished_map_or_analysis,
       SUM(CASE WHEN usage <> 'none' THEN count ELSE 0 END) AS used_last_seven_days,
       SUM(CASE WHEN usage IN ('2to4','5plus') THEN count ELSE 0 END) AS multiple_days
FROM survey_counts
GROUP BY week, channel, period
ORDER BY week DESC, channel, period;
```

For example, compare the share reporting recent use in the 30–89 and 90+ day
groups, showing response counts alongside any percentage. The unknown group
has no reported download period. No identifier links a reply to a download
or a previous submission. Participation is voluntary and may be repeated.
These proportions cannot establish install conversion, unique users or
longitudinal retention. Avoid publishing small breakdowns.
