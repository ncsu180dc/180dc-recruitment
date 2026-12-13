/**
 * 180DC recruitment: Google Calendar -> recruitment app
 *
 * Every 10 minutes this reads the interview bookings on your calendar and sends them to the app.
 * The app matches each booking to an applicant (by email, then by name) and adds it to the
 * Interviews tab. Cancelled bookings drop off, and rescheduled ones move.
 *
 * Setup (once, signed in as the Google account that owns the booking page, e.g. the club Gmail):
 *   1. Go to script.google.com > New project. Name it "180DC calendar sync".
 *   2. Replace everything in Code.gs with this file.
 *   3. Fill in the four settings below. The sync secret is in the app under Settings > Google Calendar (admins).
 *   4. Pick "setup" in the function menu at the top and click Run. Approve the permissions Google asks for.
 *      It syncs once right away and then every 10 minutes on its own.
 *
 * Booking pages: name your appointment schedules so the event title says which round it is,
 * e.g. "180DC Round 1 Interview" and "180DC Round 2 Case Interview". The words the app looks for
 * are editable in Settings > Google Calendar.
 */

const SUPABASE_URL      = 'https://pxbodhchevlkdvppoiks.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB4Ym9kaGNoZXZsa2R2cHBvaWtzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxMjEzNzgsImV4cCI6MjExMjY5NzM3OH0.1uk5_8sUmSLenpGLl9v3znEcaTnxE-nJrkdg4lIRarY';   // public key, same as web/config.js
const SYNC_SECRET       = 'PASTE-FROM-APP-SETTINGS';   // app: Settings > Google Calendar > Show sync secret. Paste it only here in Apps Script, never in GitHub.
const CALENDAR_IDS      = ['primary'];              // 'primary' = this account's main calendar. Add shared calendar IDs if needed.

const DAYS_BACK  = 30;   // also catch bookings that already happened
const DAYS_AHEAD = 90;

function syncInterviews() {
  const me = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const from = new Date(Date.now() - DAYS_BACK * 864e5);
  const to = new Date(Date.now() + DAYS_AHEAD * 864e5);
  const results = [];

  CALENDAR_IDS.forEach(function (calId) {
    const cal = calId === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(calId);
    if (!cal) throw new Error('Calendar not found or not shared with this account: ' + calId);
    const owner = (calId === 'primary' ? me : calId).toLowerCase();

    const events = cal.getEvents(from, to)
      .filter(function (e) { return !e.isAllDayEvent(); })
      .map(function (e) {
        const guests = e.getGuestList(false)
          .filter(function (g) { return g.getGuestStatus() !== CalendarApp.GuestStatus.NO; })
          .map(function (g) { return { email: (g.getEmail() || '').toLowerCase(), name: g.getName() || '' }; })
          .filter(function (g) { return g.email && g.email !== owner && g.email !== me; });
        return {
          id: e.isRecurringEvent() ? e.getId() + '_' + e.getStartTime().toISOString() : e.getId(),
          title: e.getTitle(),
          start: e.getStartTime().toISOString(),
          end: e.getEndTime().toISOString(),
          location: e.getLocation() || '',
          description: (e.getDescription() || '').slice(0, 2000),
          guests: guests,
        };
      })
      .filter(function (e) { return e.guests.length > 0; });   // a booking always has the person who booked as a guest

    const res = UrlFetchApp.fetch(SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/calendar_sync', {
      method: 'post',
      contentType: 'application/json',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
      payload: JSON.stringify({
        p_secret: SYNC_SECRET, p_source: calId === 'primary' ? me : calId, p_organizer: owner,
        p_from: from.toISOString(), p_to: to.toISOString(), p_events: events,
      }),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 300) throw new Error('Sync failed (' + res.getResponseCode() + '): ' + res.getContentText());
    results.push(res.getContentText());
  });
  console.log(results.join('\n'));
  return results;
}

// Run this once. It syncs now and then every 10 minutes.
function setup() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncInterviews'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncInterviews').timeBased().everyMinutes(10).create();
  syncInterviews();
}

// Run this to stop syncing (e.g. at the end of a cycle).
function stop() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncInterviews'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
}
