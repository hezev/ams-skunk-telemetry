-- R115 (11/12/2026): security review of the web portal.
-- 1. The record board only covers the caller, the caller's team mates and laps shared on purpose
--    (ams_best_laps.shared). Coaches (administrators) keep the whole board.
-- 2. Anonymous callers can no longer execute the coach functions.
-- 3. Grants that RLS already blocked are removed (defence in depth).
--    SELECT on ams_coaches stays for authenticated: the desktop cloud archive (cloudarchive/archive.go)
--    reads it and RLS (no policies) already returns no rows; revoking it would turn [] into an error.

begin;

do $guard$ begin
 if exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('ams_is_coach','ams_coach_laps','ams_coach_pilots','ams_coach_lap_detail') and not p.prosecdef)
 then raise exception 'R115: coach functions must be SECURITY DEFINER before ams_coaches grants are reduced';
 end if;
end $guard$;

create or replace function public.ams_public_record_board()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
with allowed as (
 select (select auth.uid()) as id where (select auth.uid()) is not null
 union select ams_team_private.peer_ids()
 union select l.pilot_id from public.ams_laps l where public.ams_is_coach()
 union select b.pilot_id from public.ams_best_laps b where public.ams_is_coach()
), all_times as (
 select l.pilot_id, l.simulator, l.circuit, l.car, l.lap_time_ms, l.completed_at
 from public.ams_laps l
 where l.lap_time_ms > 0 and nullif(trim(l.circuit),'') is not null and nullif(trim(l.car),'') is not null
  and l.pilot_id in (select id from allowed)
 union all
 select b.pilot_id, b.simulator, b.circuit, b.car, b.lap_time_ms, b.completed_at
 from public.ams_best_laps b
 where b.lap_time_ms > 0 and nullif(trim(b.circuit),'') is not null and nullif(trim(b.car),'') is not null
  and (b.pilot_id in (select id from allowed) or b.shared = true)
), personal_ranked as (
 select t.*,row_number() over(partition by pilot_id,lower(btrim(simulator)),lower(btrim(circuit)),lower(btrim(car))
 order by lap_time_ms,completed_at asc nulls last) as personal_rank
 from all_times t
), personal_bests as (
 select r.simulator,r.circuit,r.car,r.pilot_id,r.lap_time_ms,r.completed_at,
 coalesce(nullif(p.pilot_name,''),'Piloto AMS') as pilot_name
 from personal_ranked r left join public.ams_pilots p on p.id=r.pilot_id where personal_rank=1
), ranked as (
 select t.*, row_number() over(partition by simulator,circuit,car order by lap_time_ms asc,completed_at asc nulls last,pilot_id) as rank_in_combo
 from all_times t
), winners as (
 select r.simulator,r.circuit,r.car,r.pilot_id,r.lap_time_ms,r.completed_at,
 coalesce(nullif(p.pilot_name,''),'Piloto AMS') as pilot_name
 from ranked r left join public.ams_pilots p on p.id=r.pilot_id
 where r.rank_in_combo=1
), pairs as (
 -- R104: ams_laps keeps only the best lap per combination; first lap and lap count come from ams_lap_progress.
 -- A current best without a progress row still counts as one lap (never dropped from the board).
 select f.pilot_id,f.circuit_key,f.lap_time_ms as best_ms,coalesce(g.first_ms,f.lap_time_ms) as first_ms,
 coalesce(g.improvements,1) as lap_count
 from public.ams_fastest_laps f
 left join public.ams_lap_progress g on g.pilot_id=f.pilot_id and g.simulator_key=f.simulator_key
  and g.circuit_key=f.circuit_key and g.car_key=f.car_key
 where f.pilot_id in (select id from allowed)
), progress as (
 select pilot_id,
 count(*) filter(where lap_count>=2 and first_ms>best_ms) as improved_combos,
 round((sum(greatest(0,first_ms-best_ms)) filter(where lap_count>=2))::numeric/1000,3) as seconds_gained,
 round(100*sum(greatest(0,first_ms-best_ms)) filter(where lap_count>=2)::numeric
 /nullif(sum(first_ms) filter(where lap_count>=2),0),2) as improvement_pct,
 count(*) filter(where lap_count>=2) as comparable_combos
 from pairs group by pilot_id
), career as (
 select pilot_id,sum(lap_count)::bigint as total_laps,count(distinct circuit_key) as tracks,count(*) as combinations
 from pairs group by pilot_id
), win_counts as (
 select pilot_id,count(*) as records from winners group by pilot_id
), pilots as (
 select c.pilot_id,coalesce(nullif(p.pilot_name,''),'Piloto AMS') as pilot_name,
 c.total_laps,c.tracks,c.combinations,coalesce(w.records,0) as records,
 coalesce(g.improved_combos,0) as improved_combos,coalesce(g.comparable_combos,0) as comparable_combos,
 coalesce(g.seconds_gained,0) as seconds_gained,coalesce(g.improvement_pct,0) as improvement_pct
 from career c left join public.ams_pilots p on p.id=c.pilot_id
 left join win_counts w on w.pilot_id=c.pilot_id
 left join progress g on g.pilot_id=c.pilot_id
)
select jsonb_build_object(
 'records',coalesce((select jsonb_agg(to_jsonb(w) order by w.circuit,w.car,w.simulator) from personal_bests w),'[]'::jsonb),
 'progression',coalesce((select jsonb_agg(to_jsonb(p) order by p.improvement_pct desc,p.seconds_gained desc,p.improved_combos desc,p.pilot_name)
  from pilots p where p.comparable_combos>0),'[]'::jsonb),
 'career',coalesce((select jsonb_agg(to_jsonb(p) order by p.records desc,p.tracks desc,p.total_laps desc,p.pilot_name)
  from pilots p),'[]'::jsonb)
);
$function$;

revoke all on function public.ams_public_record_board() from public, anon;
grant execute on function public.ams_public_record_board() to authenticated;

revoke execute on function public.ams_coach_laps() from public, anon;
revoke execute on function public.ams_coach_pilots() from public, anon;
revoke execute on function public.ams_coach_lap_detail(uuid) from public, anon;
revoke execute on function public.ams_is_coach() from public, anon;
grant execute on function public.ams_coach_laps() to authenticated;
grant execute on function public.ams_coach_pilots() to authenticated;
grant execute on function public.ams_coach_lap_detail(uuid) to authenticated;
grant execute on function public.ams_is_coach() to authenticated;

revoke all on table public.ams_coaches from anon;
revoke insert, update, delete, truncate, references, trigger on table public.ams_coaches from authenticated;
revoke all on table public.ams_coach_invites from anon, authenticated;
revoke select on table public.ams_live_sessions from anon;
revoke insert, update, delete on table public.ams_fastest_laps from anon, authenticated;

commit;
