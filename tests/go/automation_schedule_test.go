package backend_test

import (
	"slices"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

func TestAutomationCalendar(t *testing.T) {
	for _, tc := range []struct{ rule, zone, after, want string }{
		{"FREQ=HOURLY;BYMINUTE=15", "UTC", "2026-12-25T22:15:00Z", "2026-12-25T23:15:00Z 2026-12-26T00:15:00Z"},
		{"FREQ=DAILY;BYHOUR=9;BYMINUTE=5", "Asia/Shanghai", "2026-12-25T01:04:59Z", "2026-12-25T01:05:00Z"},
		{"FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0", "Asia/Shanghai", "2026-12-25T01:00:00Z", "2026-12-28T01:00:00Z"},
		{"rrule:freq=weekly;byday=su;interval=1;bysecond=0;wkst=MO", "UTC", "2026-12-25T00:00:00Z", "2026-12-27T09:00:00Z"},
		{"5/20 7,10 * JAN-MAR MON-FRI", "UTC", "2026-12-25T00:00:00Z", "2027-01-01T07:05:00Z 2027-01-01T07:25:00Z 2027-01-01T07:45:00Z 2027-01-01T10:05:00Z"},
		{"0 0 * * FRI-SUN", "UTC", "2026-12-24T00:00:00Z", "2026-12-25T00:00:00Z 2026-12-26T00:00:00Z 2026-12-27T00:00:00Z"},
		{"0 0 29 2 *", "UTC", "2096-02-29T00:00:00Z", "2104-02-29T00:00:00Z"},
		{"0 0 13 * FRI", "UTC", "2026-12-09T00:00:00Z", "2026-12-11T00:00:00Z 2026-12-13T00:00:00Z"},
		{"0 0 */2 * FRI", "UTC", "2026-12-09T00:00:00Z", "2026-12-11T00:00:00Z 2026-12-25T00:00:00Z"},
		{"30 2 * * *", "America/New_York", "2026-03-08T01:00:00Z", "2026-03-08T07:30:00Z 2026-03-09T06:30:00Z"},
		{"30 1 * * *", "America/New_York", "2026-11-01T00:00:00Z", "2026-11-01T05:30:00Z 2026-11-02T06:30:00Z"},
		{"30 * * * *", "America/New_York", "2026-11-01T04:30:00Z", "2026-11-01T05:30:00Z 2026-11-01T06:30:00Z"},
		{"0 2 * * *", "Australia/Lord_Howe", "2026-10-03T12:00:00Z", "2026-10-03T15:30:00Z 2026-10-04T15:00:00Z"},
	} {
		t.Run(tc.rule, func(t *testing.T) {
			after, err := time.Parse(time.RFC3339, tc.after)
			if err != nil {
				t.Fatal(err)
			}
			want := strings.Fields(tc.want)
			got, err := backend.AutomationOccurrences(tc.rule, tc.zone, after, len(want))
			if err != nil {
				t.Fatal(err)
			}
			actual := []string{}
			for _, ms := range got {
				actual = append(actual, time.UnixMilli(ms).UTC().Format(time.RFC3339))
			}
			if !slices.Equal(actual, want) {
				t.Fatalf("got %v want %v", actual, want)
			}
		})
	}
}

func TestAutomationCalendarRejectsInvalid(t *testing.T) {
	for _, rule := range []string{"", "* * * *", "0 0 0 * * *", "0 0 31 FEB *", "* * 31 APR *", "1-0 * * * *", "1/0 * * * *", "*/61 * * * *", "*/2/2 * * * *", "0 0 1 13 7", "0 0 * * */8", "0 0 * * 7-0", "1,,2 * * * *", "0x10 * * * *", "1e1 * * * *", "0 0 * * sun,", "0 0 * * 8", "FREQ=DAILY;BYHOUR=0x10", "FREQ=DAILY;BYMINUTE=60", "FREQ=DAILY;BYHOUR=25", "FREQ=WEEKLY;BYDAY=3", "FREQ=WEEKLY;BYDAY=MO,", "FREQ=WEEKLY", "FREQ=HOURLY;BYHOUR=1", "FREQ=MONTHLY", "FREQ=DAILY;INTERVAL=2", "FREQ=DAILY;FREQ=HOURLY", "FREQ=DAILY;BYDAY=MO", "FREQ=DAILY;BYHOUR=1,3", strings.Repeat("1", 2049)} {
		if _, err := backend.AutomationOccurrences(rule, "UTC", time.Now(), 1); err == nil {
			t.Errorf("accepted invalid rule %q", rule)
		}
	}
	if _, err := backend.AutomationOccurrences("* * * * *", "broken/zone", time.Now(), 1); err == nil {
		t.Error("unknown time zone")
	}
}
