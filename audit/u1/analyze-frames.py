"""Extract Chrome DevTools Frames for active scroll intervals in U1 native traces."""

import gzip
import json
import statistics
import sys
from bisect import bisect_right
from collections import Counter, defaultdict
from pathlib import Path


FRAME_CATEGORY = 'disabled-by-default-devtools.timeline.frame'
FRAME_EVENTS = {'BeginFrame', 'DrawFrame', 'DroppedFrame'}


def frame_key(event):
    data = event['args']
    return data.get('layerTreeId'), data.get('frameSeqId')


def full_native_presentations(events, renderer_pid, complete):
    # Viz may report the same renderer-pipeline feedback timestamp for two
    # separately submitted surfaces. Match the actual aggregated surface ID with
    # the display's own swap trace before counting unique native presentations.
    by_surface = {}
    aggregations = defaultdict(list)
    for event in events:
        if event['pid'] == renderer_pid and event['name'] == 'PipelineReporter' and event['ph'] == 'b':
            frame = event['args'].get('frame_reporter', {})
            key = frame.get('layer_tree_host_id'), frame.get('frame_sequence')
            if frame.get('state') == 'STATE_PRESENTED_ALL' and key in complete:
                by_surface[frame.get('surface_frame_trace_id')] = key
        if event['name'] == 'Graphics.Pipeline':
            details = event['args'].get('chrome_graphics_pipeline', {})
            if details.get('step') == 'STEP_SURFACE_AGGREGATION':
                aggregations[(event['pid'], event['tid'])].append((event['ts'], details['aggregated_surface_frame_trace_ids']))
    display_feedback = {(event['pid'], event['tid'], event['ts']) for event in events if event['name'] == 'Display::FrameDisplayed'}
    aggregation_times = {}
    for lane, values in aggregations.items():
        values.sort()
        aggregation_times[lane] = [ts for ts, _ in values]
    swaps = sorted((event for event in events if event['name'] == 'Graphics.Pipeline.DrawAndSwap'), key=lambda event: event['ts'])
    starts, sequences, presentations = {}, set(), set()
    for event in swaps:
        lane = event['pid'], event['tid']
        track = (event['tid'], event.get('id2', {}).get('local'))
        if event['ph'] == 'b':
            nearest = bisect_right(aggregation_times.get(lane, []), event['ts']) - 1
            if nearest >= 0:
                ts, surfaces = aggregations[lane][nearest]
                if event['ts'] - ts <= 100:
                    starts[track] = {by_surface[surface] for surface in surfaces if surface in by_surface}
        elif event['ph'] == 'e':
            keys = starts.pop(track, set())
            if keys and (*lane, event['ts']) in display_feedback:
                sequences.update(keys)
                presentations.add(event['ts'])
    return len(sequences), len(presentations)


def summarize_window(events, start, end):
    segment = [e for e in events if start['ts'] <= e['ts'] <= end['ts']]
    wheel_marks = [e['ts'] for e in segment if e['name'] == 'InputLatency::GestureScrollUpdate' and e['ph'] == 'b']
    input_duration = (max(wheel_marks) - min(wheel_marks)) / 1000
    if input_duration < 5000:
        raise ValueError(f'Native input lasted only {input_duration:.1f}ms')
    wheel_start, wheel_end = min(wheel_marks), max(wheel_marks)
    renderer_pid = start['pid']
    renderer_frames = [e for e in events if e['pid'] == renderer_pid and e['cat'] == FRAME_CATEGORY and e['name'] in FRAME_EVENTS]
    began = [e for e in renderer_frames if e['name'] == 'BeginFrame' and wheel_start <= e['ts'] <= wheel_end]
    layer, _count = Counter(frame_key(e)[0] for e in began).most_common(1)[0]
    expected = [frame_key(e) for e in began if frame_key(e)[0] == layer]
    assert len(expected) == len(set(expected)), 'Ambiguous renderer frame sequence'
    expected_keys = set(expected)
    candidates = [e for e in renderer_frames if frame_key(e) in expected_keys]
    drawn = {frame_key(e) for e in candidates if e['name'] == 'DrawFrame'}
    partial = {frame_key(e) for e in candidates if e['name'] == 'DroppedFrame' and e['args'].get('hasPartialUpdate')}
    dropped = {frame_key(e) for e in candidates if e['name'] == 'DroppedFrame' and not e['args'].get('hasPartialUpdate')}
    complete = drawn - partial - dropped
    incomplete = [key for key in expected if key not in complete]
    consecutive = 0
    longest = 0
    for key in expected:
        consecutive = 0 if key in complete else consecutive + 1
        longest = max(longest, consecutive)
    # A DevTools draw by itself cannot prove physical presentation. The viz GPU/native
    # track confirms this headed window produced real display feedback in the same interval.
    visible_display_times = sorted({e['ts'] for e in segment if e['name'] == 'Display::FrameDisplayed'
                                    and wheel_start <= e['ts'] <= wheel_end})
    display_link = [e['ts'] for e in segment if e['name'] == 'ExternalBeginFrameSourceMac::OnDisplayLinkCallback'
                    and wheel_start <= e['ts'] <= wheel_end]
    display_gaps = [(b - a) / 1000 for a, b in zip(visible_display_times, visible_display_times[1:])]
    matched_sequences, unique_presentations = full_native_presentations(events, renderer_pid, complete)
    sequences = [e['args']['args']['data'] for e in events if e['pid'] == renderer_pid and e['name'] == 'FrameSequenceTrackerV3'
                 and wheel_start - 50000 <= e['ts'] <= wheel_end + 50000 and e['args'].get('name') == 'WheelScroll'
                 and 'data' in e['args'].get('args', {})]
    return {
        'interval': start['name'].removeprefix('U1:').removesuffix(':begin'),
        'chromeTimeWindowUs': [wheel_start, wheel_end], 'inputMs': input_duration, 'rendererPid': renderer_pid, 'layerTree': layer,
        'begin': len(expected), 'complete': len(complete), 'partial': len(partial), 'explicitDrop': len(dropped),
        'otherNonComplete': len(expected_keys - complete - partial - dropped),
        'completePercent': 100 * len(complete) / len(expected), 'longestConsecutiveIncomplete': longest,
        'incompleteFrames': [seq for _, seq in incomplete], 'displayLinkCallbacks': len(display_link),
        'nativePresentationTimestamps': len(visible_display_times), 'maxNativePresentationGapMs': max(display_gaps, default=None),
        'completeWithNativeFeedback': matched_sequences, 'uniqueFullNativePresentations': unique_presentations,
        'uniqueFullNativePercent': 100 * unique_presentations / len(expected),
        'wheelSequenceCounters': sequences,
    }


def measure(run_trace):
    with gzip.open(run_trace, 'rt') as source:
        events = json.load(source)['traceEvents']
    start_marks = [e for e in events if e['name'].startswith('U1:') and e['name'].endswith('-scroll:begin')]
    result = []
    for start in start_marks:
        end = next(e for e in events if e['name'] == start['name'].replace(':begin', ':end'))
        result.append(summarize_window(events, start, end))
    assert len(result) == 2, 'Both order and cash traces are required'
    actions = {}
    marks = {event['name']: event['ts'] for event in events if event['name'].startswith('U1:')}
    for name, end_us in marks.items():
        if name.endswith(':feedback'):
            start_us = marks[name.removesuffix(':feedback') + ':input']
            actions[name.removesuffix(':feedback')] = (end_us - start_us) / 1000
    return result, actions


def read_display(report):
    environment = report['environment']
    if not environment['headed'] or not environment['page']['focused']:
        return None
    displays = (environment.get('display') or {}).get('activeDisplays', [])
    return displays[0]['hz'] if len(displays) == 1 and not displays[0]['asleep'] else None


def long_tasks(report):
    measured = []
    for run in report['samples']:
        path = directory / f"run-{run['run']}-devtools.json.gz"
        with gzip.open(path, 'rt') as source:
            events = json.load(source)['traceEvents']
        timing = [e for e in events if e['name'].startswith(f"U1:run-{run['run']}:") and e['name'].endswith(':input')]
        main_threads = {(e['pid'], e['tid']) for e in timing}
        for ev in events:
            if ev['name'] != 'RunTask' or ev.get('dur', 0) <= 50000 or (ev['pid'], ev['tid']) not in main_threads:
                continue
            end = ev['ts'] + ev['dur']
            if not timing or end < timing[0]['ts'] or ev['ts'] > timing[-1]['ts'] + 100000:
                continue
            previous = max((mark for mark in timing if mark['ts'] <= end), key=lambda mark: mark['ts'], default={})
            children = [e for e in events if e['pid'] == ev['pid'] and e['tid'] == ev['tid'] and e['name'] != ev['name']
                        and e.get('dur', 0) > 2000 and ev['ts'] <= e['ts'] <= end]
            measured.append({'run': run['run'], 'durationMs': ev['dur'] / 1000, 'precedingUserMark': previous.get('name'),
                             'topTraceEvents': [{'name': e['name'], 'durationMs': e['dur']/1000} for e in sorted(children, key=lambda e: -e['dur'])[:8]]})
    return measured


if len(sys.argv) != 2:
    raise SystemExit('用法：python3 audit/u1/analyze-frames.py <一轮版本的原始追踪目录>')
directory = Path(sys.argv[1])
report = json.loads((directory / 'timings.json').read_text())
assert len(report['samples']) == 3, '缺少三轮测量'
refresh = read_display(report)
by_list = defaultdict(list)
result = {'physicalRefreshHz': refresh, 'frames': {}, 'inputToCorrectFeedbackMs': []}
for run in range(1, 4):
    windows, actions = measure(directory / f'run-{run}-devtools.json.gz')
    result['inputToCorrectFeedbackMs'].append(actions)
    for item in windows:
        by_list['orders' if item['interval'].endswith('order-scroll') else 'funds'].append(item)
for name, windows in by_list.items():
    ratios = [window['completePercent'] for window in windows]
    native_ratios = [window['uniqueFullNativePercent'] for window in windows]
    physical = bool(refresh and all(window['displayLinkCallbacks'] and window['nativePresentationTimestamps'] for window in windows))
    result['frames'][name] = {'measurements': windows, 'medianCompletePercent': statistics.median(ratios),
                              'worstCompletePercent': min(ratios), 'nativeDisplayFeedback': physical,
                              'medianUniqueFullNativePercent': statistics.median(native_ratios),
                              'worstUniqueFullNativePercent': min(native_ratios),
                              'target99PercentMetEveryRun': physical and min(ratios + native_ratios) >= 99}
result['mainThreadTasksOver50ms'] = long_tasks(report)
encoded = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
(directory / 'frames.json').write_text(encoded)
print(encoded, end='')
