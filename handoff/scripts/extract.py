"""Build designer-data.json from a copy of Sourdough's pztimer SQLite database.

Usage: python3 -I extract.py <path-to-db> <output.json>
"""
import json
import sqlite3
import sys

PZ_TYPES = {1: 'PZ', 2: 'PZE', 3: 'PZMax', 4: 'PZR'}
DAY_NAMES = {0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat'}


def class_type(pz_type, ride_type_desc, title):
    if ride_type_desc == 'Pro Cyclist':
        return 'ProC'
    if 'FTP' in title:
        return 'FTP'
    if ride_type_desc in ('Low Impact', 'Warm Up Ride'):
        return 'Other'
    return PZ_TYPES.get(pz_type, 'Other')


def main(db_path, out_path):
    con = sqlite3.connect('file:' + db_path + '?mode=ro', uri=True)
    q = lambda sql, *a: con.execute(sql, a).fetchall()

    zones = {}
    for ride_id, zone, secs in q('select ride_id, zone, total_seconds_in_zone from peloton_ride_time_in_zone'):
        zones.setdefault(ride_id, [0] * 7)[zone - 1] = secs

    # Zone-target segments per class: flat [start, end, zone, start, end, zone, ...] in seconds.
    segs = {}
    for ride_id, start, end, zone in q('''select parent_ride_id, start_offset, end_offset, power_zone_lower
                                          from peloton_instructor_cues where segment_type = 'power_zone'
                                          order by parent_ride_id, start_offset'''):
        segs.setdefault(ride_id, []).extend([start, end, zone])

    classes, by_row = [], {}
    rows = q('''select r.id, r.external_id, r.title, coalesce(i.instructor_name, ''), r.duration_seconds,
                       r.pz_ride_type, coalesce(t.description, ''), substr(r.original_air_time, 1, 10),
                       r.estimated_tss, r.is_purged, r.language
                from peloton_rides r
                left join instructors i on i.id = r.primary_instructor_id
                left join ride_types t on t.id = r.ride_type''')
    for rid, ext, title, ins, dur, pzt, rtd, air, tss, purged, lang in rows:
        by_row[rid] = ext
        classes.append({
            'id': ext, 'title': title, 'instructor': ins, 'min': round(dur / 60),
            'type': class_type(pzt, rtd, title), 'aired': air, 'tss': tss,
            'zoneSec': zones.get(rid), 'seg': segs.get(rid), 'purged': bool(purged), 'lang': lang,
        })

    programs = []
    for pid, slug, name, days, start in q('select id, friendly_name, name, ride_days, start_date from custom_program order by start_date'):
        day_list = [DAY_NAMES[int(d)] for d in days.replace(' ', '').split(',')]
        per_week = len(day_list)
        rides = []
        for k, (ride_id,) in enumerate(q('select ride_id from custom_program_rides where custom_program_id = ? order by sort_order', pid)):
            rides.append({'week': k // per_week + 1, 'day': day_list[k % per_week], 'id': by_row.get(ride_id)})
        programs.append({'slug': slug, 'name': name, 'start': start, 'days': day_list,
                         'weeks': (len(rides) + per_week - 1) // per_week, 'rides': rides})

    snapshot = q('select max(updated_at) from peloton_rides')[0][0]
    with open(out_path, 'w') as f:
        json.dump({'version': 2, 'snapshot': snapshot, 'classes': classes, 'programs': programs}, f, separators=(',', ':'))
    print(f'{len(classes)} classes, {len(programs)} programs, snapshot {snapshot} -> {out_path}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
