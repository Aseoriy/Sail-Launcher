-- Alerts Manager in the launcher: admins see hidden alerts too, and can edit, hide and delete alerts.
-- Everyone else keeps seeing active alerts only.

grant update (message, type, action_text, action_url, active) on table public.alerts to authenticated;
grant delete on table public.alerts to authenticated;
grant update (message, type, action_text, action_url, active, target_versions) on table public.version_alerts to authenticated;
grant delete on table public.version_alerts to authenticated;
grant delete on table public.launcher_update_directives to authenticated;

create policy "Alert admins can read every global alert"
on public.alerts for select to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

create policy "Alert admins can edit global alerts"
on public.alerts for update to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true')
with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

create policy "Alert admins can delete global alerts"
on public.alerts for delete to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

create policy "Alert admins can read every version alert"
on public.version_alerts for select to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

create policy "Alert admins can edit version alerts"
on public.version_alerts for update to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true')
with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

create policy "Alert admins can delete version alerts"
on public.version_alerts for delete to authenticated
using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true');

-- A rollback or re-update has to be retracted before it can be deleted.
create policy "Alert admins can delete retracted update directives"
on public.launcher_update_directives for delete to authenticated
using (
  active = false
  and coalesce((select auth.jwt()) -> 'app_metadata' ->> 'alert_admin', 'false') = 'true'
);
