import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    getAlarmRemainingSeconds,
    getCountdownRemainingSeconds,
    getAlarmSyncStatus,
    initializeAlarmService,
    normalizeAlarmTask,
    pauseAlarmTaskSchedule,
    prepareAlarmTaskSchedule,
    stopAlarmAudio,
    syncAlarmTasks
} from '../src/core/alarmService.js';
import {
    filterAlarmTasks,
    formatAlarmDuration,
    getAlarmScheduleLabel,
    getAlarmTaskStatus
} from '../src/tools/alarm-clock/taskListView.js';
import { createAlarmTask } from '../src/tools/alarm-clock/taskFactory.js';
import { enqueueUniqueAudioTask } from '../src/tools/alarm-clock/audioManager.js';
import {
    displayAlarmAudioName,
    formatAudioFileSize,
    getAlarmAudioMetadata,
    sortAlarmAudioFiles
} from '../src/tools/alarm-clock/actionConfigView.js';
import {
    ALARM_STORAGE_KEY,
    applyTriggeredAlarmTaskState,
    readAlarmData,
    recordTriggeredAlarm,
    recordTriggeredAlarmOnce,
    reorderAlarmTasks,
    updateAlarmData,
    writeAlarmData
} from '../src/core/alarmStore.js';
import {
    pauseAlarmTask,
    restartCountdownTask,
    resumeAlarmTask,
    toggleAlarmTask
} from '../src/tools/alarm-clock/taskState.js';
import { AlarmSyncQueue } from '../src/core/alarmSync.js';

function countdownTask(seconds = 60) {
    return {
        id: 'countdown-test',
        type: 'countdown',
        action: 'notify',
        enabled: true,
        paused: false,
        config: { totalSeconds: seconds, remainingSeconds: seconds }
    };
}

test('countdown scheduling uses an absolute deadline instead of a frontend interval', () => {
    const before = Date.now();
    const task = prepareAlarmTaskSchedule(countdownTask(90));
    const after = Date.now();

    assert.ok(task.config.deadlineAt >= before + 90_000);
    assert.ok(task.config.deadlineAt <= after + 90_000);
});

test('pausing a countdown preserves remaining time without keeping a timer alive', () => {
    const task = countdownTask(120);
    task.config.deadlineAt = Date.now() + 45_000;
    pauseAlarmTaskSchedule(task);

    assert.equal('deadlineAt' in task.config, false);
    assert.ok(task.config.remainingSeconds >= 44 && task.config.remainingSeconds <= 45);
    task.paused = true;
    assert.equal(getCountdownRemainingSeconds(task), task.config.remainingSeconds);
});

test('next alarm countdown covers fixed, interval and one-time schedules', () => {
    const now = new Date(2026, 7, 3, 10, 0, 0, 0).getTime(); // Monday
    const fixed = {
        type: 'fixed', enabled: true, paused: false,
        config: { time: '09:00', repeatEnabled: true, repeatDays: [2] }
    };
    const oneTime = {
        type: 'fixed', enabled: true, paused: false,
        config: { time: '11:00', repeatEnabled: false, repeatDays: [] }
    };
    const interval = {
        type: 'interval', enabled: true, paused: false,
        config: { intervalMs: 60_000, nextTriggerAt: now + 30_000 }
    };

    assert.equal(getAlarmRemainingSeconds(fixed, now), 23 * 60 * 60);
    assert.equal(getAlarmRemainingSeconds(oneTime, now), 60 * 60);
    assert.equal(getAlarmRemainingSeconds(interval, now), 30);

    interval.paused = true;
    interval.config.remainingIntervalMs = 12_000;
    assert.equal(getAlarmRemainingSeconds(interval, now), Infinity);
    assert.equal(getAlarmRemainingSeconds(interval, now, { includePaused: true }), 12);
});

test('legacy repeating alarms are migrated to an explicit all-days schedule', () => {
    const task = { type: 'fixed', config: { time: '09:00', repeatDays: [] } };
    normalizeAlarmTask(task);
    assert.equal(task.config.repeatEnabled, true);
    assert.deepEqual(task.config.repeatDays, [0, 1, 2, 3, 4, 5, 6]);
});

test('hourly alarms resume at midnight on the next enabled day', () => {
    const now = new Date(2026, 7, 3, 10, 30, 0, 0).getTime(); // Monday
    const task = {
        type: 'hourly', enabled: true, paused: false,
        config: { repeatEnabled: true, repeatDays: [2] }
    };
    const nextTuesday = new Date(2026, 7, 4, 0, 0, 0, 0).getTime();
    assert.equal(getAlarmRemainingSeconds(task, now), (nextTuesday - now) / 1000);

    task.config.repeatDays = [1];
    assert.equal(getAlarmRemainingSeconds(task, now), 30 * 60);
    const lateMonday = new Date(2026, 7, 3, 23, 30, 0, 0).getTime();
    const followingMonday = new Date(2026, 7, 10, 0, 0, 0, 0).getTime();
    assert.equal(getAlarmRemainingSeconds(task, lateMonday), (followingMonday - lateMonday) / 1000);
});

test('alarm duration formatting is stable for fractional and long durations', () => {
    assert.equal(formatAlarmDuration(0), '00:00:00');
    assert.equal(formatAlarmDuration(61.2), '00:01:02');
    assert.equal(formatAlarmDuration(100 * 60 * 60), '100:00:00');
});

test('alarm filters distinguish active, paused and ended reminders without changing their order', () => {
    const active = { id: 'active', enabled: true, paused: false };
    const paused = { id: 'paused', enabled: true, paused: true };
    const completed = { id: 'completed', enabled: false, paused: false };
    const disabledWhilePaused = { id: 'disabled', enabled: false, paused: true };
    const tasks = [paused, completed, active, disabledWhilePaused];

    assert.equal(getAlarmTaskStatus(active), 'active');
    assert.equal(getAlarmTaskStatus(paused), 'paused');
    assert.equal(getAlarmTaskStatus(completed), 'completed');
    assert.equal(getAlarmTaskStatus(disabledWhilePaused), 'completed');
    assert.deepEqual(filterAlarmTasks(tasks), tasks);
    assert.deepEqual(filterAlarmTasks(tasks, 'active'), [active]);
    assert.deepEqual(filterAlarmTasks(tasks, 'paused'), [paused]);
    assert.deepEqual(filterAlarmTasks(tasks, 'completed'), [completed, disabledWhilePaused]);
    assert.deepEqual(tasks, [paused, completed, active, disabledWhilePaused]);
});

test('weekly alarm labels describe weekdays, weekends and custom day order', () => {
    const task = { type: 'fixed', config: { time: '09:00', repeatEnabled: true } };
    for (const [repeatDays, label] of [
        [[5, 4, 3, 2, 1, 1], '09:00 · 工作日'],
        [[6, 0], '09:00 · 周末'],
        [[0, 1, 2, 3, 4, 5, 6], '09:00 · 每天'],
        [['0', '5', '1'], '09:00 · 每周一、五、日']
    ]) {
        task.config.repeatDays = repeatDays;
        assert.equal(getAlarmScheduleLabel(task), label);
    }
});

test('schedule labels explain countdowns, intervals and one-time reminders', () => {
    assert.equal(getAlarmScheduleLabel({
        type: 'countdown', config: { totalSeconds: 3665 }
    }), '1小时 1分钟 5秒');
    assert.equal(getAlarmScheduleLabel({
        type: 'interval', config: { intervalValue: 30, intervalUnit: 'minutes' }
    }), '每 30 分钟');
    assert.equal(getAlarmScheduleLabel({
        type: 'interval', config: { intervalValue: 2, intervalUnit: 'hours' }
    }), '每 2 小时');
    assert.equal(getAlarmScheduleLabel({
        type: 'fixed', config: { time: '09:00', repeatEnabled: false, repeatDays: [1] }
    }), '09:00 · 仅一次');
    assert.equal(getAlarmScheduleLabel({
        type: 'hourly', config: { repeatEnabled: false }
    }), '每逢整点 · 仅一次');
});

test('alarm task factory validates schedules and produces serializable tasks', () => {
    const { task } = createAlarmTask({
        name: '喝水',
        type: 'interval',
        action: 'notify',
        intervalValue: '30',
        intervalUnit: 'minutes'
    }, { id: 'alarm-1', now: new Date('2026-08-08T00:00:00.000Z') });
    assert.deepEqual(task, {
        id: 'alarm-1',
        name: '喝水',
        type: 'interval',
        action: 'notify',
        enabled: true,
        paused: false,
        createdAt: '2026-08-08T00:00:00.000Z',
        config: { intervalValue: 30, intervalUnit: 'minutes', intervalMs: 1_800_000 }
    });

    assert.equal(createAlarmTask({
        name: '错误倒计时', type: 'countdown', action: 'notify', hours: 0, minutes: 60, seconds: 0
    }).error, '倒计时时间超出有效范围');
    assert.equal(createAlarmTask({
        name: '无重复日', type: 'fixed', action: 'notify', time: '09:00', repeatEnabled: true
    }).error, '重复提醒至少选择一天');
});

test('invalid repeat-day input returns a validation message instead of throwing', () => {
    assert.equal(createAlarmTask({
        name: '错误重复日', type: 'hourly', action: 'notify', repeatDays: '1,2,3'
    }).error, '重复提醒至少选择一天');
});

test('alarm audio queue coalesces duplicates and stays bounded', () => {
    const first = { id: 'alarm-1' };
    const second = { id: 'alarm-2' };
    const third = { id: 'alarm-3' };

    assert.deepEqual(enqueueUniqueAudioTask([first], 'alarm-0', first, 2), {
        queue: [first],
        added: false
    });
    assert.deepEqual(enqueueUniqueAudioTask([first], 'alarm-2', second, 2), {
        queue: [first],
        added: false
    });
    assert.deepEqual(enqueueUniqueAudioTask([first, second], 'alarm-0', third, 2), {
        queue: [second, third],
        added: true
    });
});

test('sound alarms require a playable file and audio sizes handle invalid input', () => {
    assert.equal(createAlarmTask({
        name: '无声闹钟',
        type: 'countdown',
        action: 'sound',
        hours: 0,
        minutes: 1,
        seconds: 0
    }).error, '请先添加并选择提示音');

    const { task } = createAlarmTask({
        name: '有声闹钟',
        type: 'countdown',
        action: 'sound',
        hours: 0,
        minutes: 1,
        seconds: 0,
        audio: { path: 'C:\\Alarm\\tone.mp3', name: 'tone.mp3' }
    }, { id: 'sound-1' });
    assert.equal(task.config.audioPath, 'C:\\Alarm\\tone.mp3');
    assert.equal(formatAudioFileSize(Number.NaN), '0 B');
    assert.equal(formatAudioFileSize(1536), '1.5 KB');
    assert.equal(displayAlarmAudioName('dtkit-林间微风.wav'), '林间微风');
    assert.equal(displayAlarmAudioName('dtkit-星河八音盒.wav'), '星河八音盒');
    assert.equal(getAlarmAudioMetadata('dtkit-晴空钢琴.wav').kind, 'music');
    assert.equal(getAlarmAudioMetadata('dtkit-晨光.wav').kind, 'chime');
    assert.equal(getAlarmAudioMetadata('custom.mp3').kind, 'custom');
    assert.deepEqual(
        sortAlarmAudioFiles([
            { name: 'user-b.mp3' },
            { name: 'dtkit-轻钟.wav' },
            { name: 'dtkit-活力晨醒.wav' },
            { name: 'user-a.wav' },
            { name: 'dtkit-林间微风.wav' }
        ]).map(item => item.name),
        ['dtkit-林间微风.wav', 'dtkit-活力晨醒.wav', 'dtkit-轻钟.wav', 'user-b.mp3', 'user-a.wav']
    );
});

test('alarm store owns persistence and applies trigger state consistently', () => {
    const values = new Map();
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value)
    };
    const stored = { tasks: [{ id: 'countdown-1', type: 'countdown', enabled: true, config: {
        remainingSeconds: 30,
        deadlineAt: 123
    } }] };
    assert.equal(writeAlarmData(stored, storage), true);
    assert.deepEqual(readAlarmData(storage), stored);
    assert.ok(values.has(ALARM_STORAGE_KEY));

    const now = new Date(2026, 7, 8, 12, 0, 0).getTime();
    const data = {
        ...stored,
        completedToday: 2,
        lastDate: new Date(now).toDateString()
    };
    assert.equal(recordTriggeredAlarm(data, { id: 'countdown-1' }, now), true);
    assert.equal(data.tasks[0].enabled, false);
    assert.equal(data.tasks[0].config.remainingSeconds, 0);
    assert.equal('deadlineAt' in data.tasks[0].config, false);
    assert.equal(data.completedToday, 3);

    const interval = { type: 'interval', config: { intervalMs: 60_000 } };
    assert.equal(applyTriggeredAlarmTaskState(interval, now), true);
    assert.equal(interval.config.nextTriggerAt, now + 60_000);
    assert.equal(recordTriggeredAlarm(data, { id: 'missing' }, now), false);
    assert.equal(data.completedToday, 3);
});

test('alarm task state transitions preserve deterministic countdown schedules', () => {
    const now = 1_800_000_000_000;
    const task = countdownTask(120);
    task.config.deadlineAt = now + 45_000;
    const tasks = [task];

    assert.equal(pauseAlarmTask(tasks, task.id, now), task);
    assert.equal(task.paused, true);
    assert.equal(task.pausedAt, now);
    assert.equal(task.config.remainingSeconds, 45);

    assert.equal(resumeAlarmTask(tasks, task.id, now + 5_000), task);
    assert.equal(task.paused, false);
    assert.equal('pausedAt' in task, false);
    assert.equal(task.config.deadlineAt, now + 50_000);

    assert.equal(toggleAlarmTask(tasks, task.id, now + 10_000), task);
    assert.equal(task.enabled, false);
    task.config.remainingSeconds = 0;
    assert.equal(restartCountdownTask(tasks, task.id, now + 20_000), task);
    assert.equal(task.enabled, true);
    assert.equal(task.config.remainingSeconds, 120);
    assert.equal(task.config.deadlineAt, now + 140_000);
});

test('stale pause and resume actions cannot change an already transitioned schedule', () => {
    const now = 1_800_000_000_000;
    const task = prepareAlarmTaskSchedule(countdownTask(120), { now });
    const tasks = [task];

    assert.equal(resumeAlarmTask(tasks, task.id, now + 10_000), null);
    assert.equal(task.config.deadlineAt, now + 120_000);
    pauseAlarmTask(tasks, task.id, now + 20_000);
    assert.equal(pauseAlarmTask(tasks, task.id, now + 30_000), null);
    assert.equal(task.pausedAt, now + 20_000);
    assert.equal(task.config.remainingSeconds, 100);

    resumeAlarmTask(tasks, task.id, now + 40_000);
    assert.equal(task.config.deadlineAt, now + 140_000);
    assert.equal(resumeAlarmTask(tasks, task.id, now + 50_000), null);
    assert.equal(task.config.deadlineAt, now + 140_000);
});

test('restarting a paused countdown starts a fresh active schedule', () => {
    const now = 1_800_000_000_000;
    const task = countdownTask(120);
    task.paused = true;
    task.pausedAt = now - 10_000;
    task.config.remainingSeconds = 15;

    assert.equal(restartCountdownTask([task], task.id, now), task);
    assert.equal(task.enabled, true);
    assert.equal(task.paused, false);
    assert.equal('pausedAt' in task, false);
    assert.equal(task.config.remainingSeconds, 120);
    assert.equal(task.config.deadlineAt, now + 120_000);
});

test('independent alarm pages mutate the latest shared record without deleting other pages tasks', async () => {
    const values = new Map();
    const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    let pending = Promise.resolve();
    const locks = { request: (_name, callback) => {
        const operation = pending.then(callback);
        pending = operation.catch(() => {});
        return operation;
    } };
    writeAlarmData({ tasks: [], completedToday: 4, lastDate: 'today' }, storage);
    await Promise.all([
        updateAlarmData(data => { data.tasks.push({ id: 'first', enabled: true }); }, { storage, locks }),
        updateAlarmData(data => { data.tasks.push({ id: 'second', enabled: true }); }, { storage, locks })
    ]);
    await updateAlarmData(data => { data.tasks.find(task => task.id === 'first').enabled = false; }, { storage, locks });
    const data = readAlarmData(storage);
    assert.deepEqual(data.tasks, [{ id: 'first', enabled: false }, { id: 'second', enabled: true }]);
    assert.equal(data.completedToday, 4);
    assert.equal(data.revision, 3);
});

test('reordering a stale alarm page preserves new tasks and does not resurrect deleted tasks', () => {
    const tasks = [{ id: 'a' }, { id: 'new' }, { id: 'c' }];
    assert.deepEqual(reorderAlarmTasks(tasks, ['c', 'deleted', 'a']), [{ id: 'c' }, { id: 'a' }, { id: 'new' }]);
});

test('an alarm trigger is recorded once across native windows and missed-trigger replay', () => {
    const now = 1_800_000_000_000;
    const data = { tasks: [countdownTask()], completedToday: 2, lastDate: new Date(now).toDateString() };
    const trigger = { id: 'countdown-test', triggerId: 'native-trigger-1', triggeredAt: now };
    assert.equal(recordTriggeredAlarmOnce(data, trigger, now), true);
    assert.equal(recordTriggeredAlarmOnce(data, trigger, now + 2000), false);
    assert.equal(data.completedToday, 3);
    assert.deepEqual(data.processedTriggers, ['native-trigger-1']);
});

test('a delayed completion cannot disable a countdown that has since restarted', () => {
    const now = 1_800_000_000_000;
    const task = prepareAlarmTaskSchedule(countdownTask(120), { now });
    const data = { tasks: [task] };
    const trigger = {
        id: task.id, type: 'countdown', triggerId: 'previous-run', triggeredAt: now - 10_000,
        config: { deadlineAt: now - 10_000 }
    };

    assert.equal(recordTriggeredAlarmOnce(data, trigger, now), true);
    assert.equal(task.enabled, true);
    assert.equal(task.config.deadlineAt, now + 120_000);
    assert.equal(task.config.remainingSeconds, 120);
    assert.equal(data.completedToday, 1);
    assert.equal(recordTriggeredAlarmOnce(data, trigger, now), false);
});

test('a delayed trigger cannot complete a reminder whose timing type has changed', () => {
    const now = 1_800_000_000_000;
    const task = {
        id: 'edited', type: 'fixed', enabled: true, paused: false,
        config: { time: '10:00', repeatEnabled: false, repeatDays: [] }
    };
    const data = { tasks: [task] };
    const trigger = {
        id: task.id, type: 'countdown', triggerId: 'old-countdown', triggeredAt: now,
        config: { totalSeconds: 60, remainingSeconds: 60, deadlineAt: now }
    };

    assert.equal(recordTriggeredAlarmOnce(data, trigger, now), true);
    assert.equal(task.enabled, true);
    assert.equal(task.config.time, '10:00');
    assert.equal(data.completedToday, 1);
    assert.equal(recordTriggeredAlarmOnce(data, trigger, now), false);
});

test('old fixed and hourly triggers preserve edited one-time schedules', () => {
    const now = 1_800_000_000_000;
    const scenarios = [
        { type: 'fixed', current: { time: '10:00', repeatEnabled: false },
            previous: { time: '09:00', repeatEnabled: false } },
        { type: 'fixed', current: { time: '09:00', repeatEnabled: false },
            previous: { time: '09:00', repeatEnabled: true, repeatDays: [1, 2, 3, 4, 5] } },
        { type: 'hourly', current: { repeatEnabled: false },
            previous: { repeatEnabled: true, repeatDays: [0, 6] } }
    ];

    for (const [index, { type, current, previous }] of scenarios.entries()) {
        const task = { id: 'edited', type, enabled: true, paused: false, config: current };
        const data = { tasks: [task] };
        assert.equal(recordTriggeredAlarmOnce(data, {
            id: task.id, type, triggerId: `old-schedule-${index}`, triggeredAt: now,
            config: previous
        }, now), true);
        assert.equal(task.enabled, true);
        assert.equal(data.completedToday, 1);
    }

    const unchanged = { id: 'unchanged', type: 'fixed', enabled: true,
        config: { time: '10:00', repeatEnabled: false } };
    const data = { tasks: [unchanged] };
    assert.equal(recordTriggeredAlarmOnce(data, {
        ...structuredClone(unchanged), triggerId: 'current-schedule', triggeredAt: now
    }, now), true);
    assert.equal(unchanged.enabled, false);
    assert.equal(data.completedToday, 1);
});

test('replaying an older completion cannot reset a newer day completion count', () => {
    const today = new Date(2026, 7, 8, 12, 0, 0).getTime();
    const yesterday = new Date(2026, 7, 7, 12, 0, 0).getTime();
    const task = countdownTask();
    const data = { tasks: [task], completedToday: 3, lastDate: new Date(today).toDateString() };

    assert.equal(recordTriggeredAlarmOnce(data, {
        id: task.id, triggerId: 'yesterday', triggeredAt: yesterday
    }, today), true);
    assert.equal(task.enabled, false);
    assert.equal(data.completedToday, 3);
    assert.equal(data.lastDate, new Date(today).toDateString());
});

test('a failed alarm persistence transaction leaves the previous shared record intact', async () => {
    const initial = JSON.stringify({ tasks: [{ id: 'existing' }], revision: 5 });
    const storage = { getItem: () => initial, setItem: () => { throw new Error('disk full'); } };
    await assert.rejects(updateAlarmData(data => { data.tasks.push({ id: 'new' }); }, { storage, locks: null }), /保存闹钟数据失败/);
    assert.deepEqual(readAlarmData(storage), JSON.parse(initial));
});

test('alarm transactions reject task IDs that the native scheduler cannot read', async () => {
    let stored = JSON.stringify({ tasks: [{ id: 'existing' }], revision: 5 });
    const initial = stored;
    const storage = { getItem: () => stored, setItem: (_key, value) => { stored = value; } };

    for (const invalidId of [null, 1, {}, '']) {
        await assert.rejects(updateAlarmData(data => {
            data.tasks.push({ id: invalidId });
        }, { storage, locks: null }), /闹钟任务标识无效或重复/);
        assert.equal(stored, initial);
    }
});

test('embedded alarm pages delegate scheduling and audio control to the trusted parent service', async () => {
    const previousWindow = globalThis.window;
    const calls = [];
    const status = { state: 'synced' };
    const parent = { location: { origin: 'https://tauri.localhost' }, __DTKIT_SHARED_ALARM_SERVICE__: {
        ready: async () => calls.push('ready'),
        sync: async tasks => { calls.push(tasks[0].id); return true; },
        getStatus: () => status,
        stopAudio: id => { calls.push(id || 'stopAll'); return true; }
    } };
    globalThis.window = { parent, location: { origin: 'https://tauri.localhost' }, __DTKIT_TOOL_PAGE_CONTEXT: { embedded: true } };
    try {
        await initializeAlarmService();
        assert.equal(await syncAlarmTasks([{ id: 'shared-task' }]), true);
        assert.equal(getAlarmSyncStatus(), status);
        assert.equal(stopAlarmAudio('shared-task'), true);
        assert.equal(stopAlarmAudio(), true);
        assert.deepEqual(calls, ['ready', 'shared-task', 'shared-task', 'stopAll']);
    } finally {
        if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    }
});

test('alarm sync queue retries transient failures and reports recovery', async () => {
    let attempts = 0;
    const delays = [];
    const states = [];
    const queue = new AlarmSyncQueue(async () => {
        attempts++;
        if (attempts < 3) throw new Error('temporary IPC failure');
        return true;
    }, {
        retryDelays: [10, 20],
        wait: async delay => delays.push(delay),
        onStatus: status => states.push(status.state)
    });

    assert.equal(await queue.request([{ id: 'alarm-1' }]), true);
    assert.equal(attempts, 3);
    assert.deepEqual(delays, [10, 20]);
    assert.deepEqual(states, ['syncing', 'retrying', 'syncing', 'retrying', 'syncing', 'synced']);
});

test('alarm sync queue always finishes with the newest pending snapshot', async () => {
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const syncedIds = [];
    const queue = new AlarmSyncQueue(async tasks => {
        syncedIds.push(tasks.map(task => task.id));
        if (syncedIds.length === 1) await firstGate;
        return true;
    }, { retryDelays: [] });

    const firstRequest = queue.request([{ id: 'old' }]);
    const latestRequest = queue.request([{ id: 'latest' }]);
    releaseFirst();
    await Promise.all([firstRequest, latestRequest]);
    assert.deepEqual(syncedIds, [['old'], ['latest']]);
});

test('alarm sync queue exposes a final failure after bounded retries', async () => {
    const states = [];
    const queue = new AlarmSyncQueue(async () => {
        throw new Error('persistent IPC failure');
    }, {
        retryDelays: [],
        onStatus: status => states.push(status.state)
    });

    await assert.rejects(queue.request([{ id: 'alarm-1' }]), /persistent IPC failure/);
    assert.deepEqual(states, ['syncing', 'failed']);
});

test('alarm tool contains only the visible countdown refresh interval', async () => {
    const source = await readFile(new URL('../src/tools/alarm-clock/index.js', import.meta.url), 'utf8');
    const intervals = source.match(/setInterval\s*\(/g) || [];

    assert.equal(intervals.length, 1);
    assert.equal(source.includes('alarmState.timers'), false);
    assert.match(source, /syncAlarmTasks\(data\.tasks\)/);
    assert.match(source, /dtkit:power-state/);
    assert.match(source, /clearInterval\(alarmState\.countdownInterval\)/);
    assert.match(source, /getElementById\('taskListPanel'\)/);
    assert.match(source, /new AlarmAudioManager\(\)/);
    assert.match(source, /updateAlarmTaskCountdowns\(/);
    assert.doesNotMatch(source, /querySelector\(`\[data-countdown-id=/);
    assert.match(source, /saveTasks\(\{ sync: false, mutate:/);
    assert.doesNotMatch(source, /cdn\.jsdelivr\.net|window\.Sortable|preloadedAudios/);
});

test('desktop organizer webview is created lazily instead of at app startup', async () => {
    const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
    const capability = JSON.parse(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
    const rustSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

    assert.deepEqual(config.app.windows.map(window => window.label || 'main'), ['main']);
    assert.ok(capability.permissions.includes('core:window:allow-minimize'));
    assert.ok(capability.permissions.includes('core:window:allow-unminimize'));
    assert.match(rustSource, /ensure_desktop_organizer_window/);
    assert.match(rustSource, /APP_SUSPENDED/);
    assert.match(rustSource, /"app-power-state"/);
    assert.match(rustSource, /SetMemoryUsageTargetLevel/);
    assert.match(rustSource, /MinimizeMode::Standard/);
    assert.match(rustSource, /MinimizeMode::Efficient/);
    assert.match(rustSource, /MinimizeMode::Deep/);
    assert.match(rustSource, /TrayIconBuilder/);
});

test('main window close routes to the tray and only the tray quit action exits', async () => {
    const rustSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

    assert.match(rustSource, /WindowEvent::CloseRequested\s*\{\s*api/);
    assert.match(rustSource, /api\.prevent_close\(\)/);
    assert.match(rustSource, /"quit"\s*=>\s*app\.exit\(0\)/);
    assert.doesNotMatch(rustSource, /std::process::exit\(0\)/);
});

test('a second app launch is intercepted before other plugins and dispatches its validated target', async () => {
    const cargo = await readFile(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
    const rustSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    const singleInstanceIndex = rustSource.indexOf('.plugin(tauri_plugin_single_instance::init');
    const dialogIndex = rustSource.indexOf('.plugin(tauri_plugin_dialog::init())');

    assert.match(cargo, /tauri-plugin-single-instance/);
    assert.ok(singleInstanceIndex >= 0 && singleInstanceIndex < dialogIndex);
    assert.match(rustSource, /tauri_plugin_single_instance::init\(\|app, args, _cwd\|[\s\S]*LaunchTarget::parse[\s\S]*launch_target\(app, target\)/);
});

test('restoring the main window resumes frontend rendering before it is shown', async () => {
    const rustSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    const ensureMainWindow = rustSource.match(/fn ensure_main_window[\s\S]*?\r?\n\}\r?\n\r?\nfn setup_tray/)?.[0] || '';

    assert.match(ensureMainWindow, /emit_main_power_state\(window\.app_handle\(\), false, false\)/);
    assert.match(ensureMainWindow, /set_webview_memory_target\(&window, false\)/);
});

test('deep sleep keeps alarm completion events for the recreated frontend', async () => {
    const rustSource = await readFile(new URL('../src-tauri/src/alarm_scheduler.rs', import.meta.url), 'utf8');
    const frontendSource = await readFile(new URL('../src/core/alarmService.js', import.meta.url), 'utf8');

    assert.match(rustSource, /missed_triggers/);
    assert.match(rustSource, /take_missed_alarm_triggers/);
    assert.match(frontendSource, /take_missed_alarm_triggers/);
});
