function clockDial() {
    const ticks = Array.from({ length: 60 }, (_, index) => {
        const major = index % 5 === 0;
        return `<path transform="rotate(${index * 6})" d="M0 -43v${major ? 5 : 2}" stroke-width="${major ? 2 : 1}" opacity="${major ? .8 : .36}"/>`;
    }).join('');
    return `<svg class="alarm-dial" viewBox="-50 -50 100 100" stroke="currentColor" stroke-linecap="round" aria-hidden="true">
        ${ticks}
        <path id="alarmHourHand" d="M0 3V-22" stroke-width="4"/>
        <path id="alarmMinuteHand" d="M0 4V-33" stroke-width="2.6"/>
        <path id="alarmSecondHand" d="M0 8V-36" stroke="#f57143" stroke-width="1.5"/>
        <circle r="3" fill="#f57143" stroke="none"/>
    </svg>`;
}

export function getAlarmTemplate() {
    return `
        <div class="view-container alarm-clock-view">
            <header class="alarm-workspace-header">
                <div class="alarm-heading">
                    <span class="alarm-heading-badge" aria-hidden="true"><i class="ri-alarm-line"></i></span>
                    <h1 class="alarm-title">定时闹钟</h1>
                </div>
                <div class="alarm-header-actions">
                    <div class="alarm-sync-status" id="alarmSyncStatus" data-state="idle" role="status">
                        <i class="ri-check-line" aria-hidden="true"></i><span>调度就绪</span>
                    </div>
                    <button id="stopAllAlarmsBtn" class="alarm-stop-all-btn" type="button" title="停止所有正在播放的提示音">
                        <i class="ri-stop-circle-line" aria-hidden="true"></i> 停止响铃
                    </button>
                </div>
            </header>

            <section class="alarm-overview" aria-label="时间概览">
                <svg class="alarm-waves" viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M0 110 C185 -27 236 220 440 114 S680 -9 795 63 S943 107 1000 25 V160 H0Z"/>
                    <path d="M0 52 Q115 211 293 116 T625 85 T1000 64 V160 H0Z"/>
                    <path d="M0 140 C225 56 335 40 525 117 S811 7 1000 88 V160 H0Z"/>
                </svg>
                <div class="alarm-clock-face">
                    ${clockDial()}
                    <div><div class="alarm-current-time" id="alarmCurrentTime" aria-label="当前时间">--:--</div>
                    <p class="alarm-current-date" id="alarmCurrentDate"></p></div>
                </div>
                <div class="alarm-next-card">
                    <div class="alarm-next-label"><i class="ri-alarm-line" aria-hidden="true"></i><span>下一个提醒</span></div>
                    <div class="alarm-next-title" id="nextAlarmName">暂无提醒</div>
                    <div class="alarm-next-time" id="nextAlarmCountdown" aria-label="距离下一个提醒">--:--:--</div>
                    <p class="alarm-next-detail" id="nextAlarmDetail"></p>
                </div>
                <div class="alarm-header-stats">
                    <div class="alarm-stat-card alarm-stat-card--active">
                        <span class="alarm-stat-label">进行中</span>
                        <span class="alarm-stat-value" id="activeTaskCount">0</span>
                    </div>
                    <div class="alarm-stat-card">
                        <span class="alarm-stat-label">今日已提醒</span>
                        <span class="alarm-stat-value" id="completedTodayCount">0</span>
                    </div>
                </div>
            </section>

            <div class="alarm-main-container">
                <section class="alarm-config-panel" aria-labelledby="alarmFormTitle">
                    <div class="alarm-panel-heading">
                        <h2 class="alarm-panel-title" id="alarmFormTitle">新建提醒</h2>
                        <p class="alarm-panel-subtitle" id="alarmFormSubtitle"></p>
                    </div>
                    <form id="alarmTaskForm" novalidate>
                        <div class="alarm-input-group">
                            <label class="alarm-label" for="alarmTaskName">提醒名称</label>
                            <input type="text" id="alarmTaskName" class="alarm-input" maxlength="80" required
                                autocomplete="off" placeholder="例如，起身活动一下">
                        </div>
                        <div class="alarm-input-group">
                            <span class="alarm-label" id="alarmTypeLabel">定时方式</span>
                            <select id="alarmTaskType" class="is-initially-hidden" aria-label="定时方式" tabindex="-1">
                                <option value="countdown">倒计时</option><option value="fixed">固定时间</option>
                                <option value="hourly">整点报时</option><option value="interval">间隔提醒</option>
                            </select>
                            <div class="alarm-type-switch" role="group" aria-labelledby="alarmTypeLabel">
                                <button type="button" data-alarm-type="countdown" aria-pressed="true">倒计时</button>
                                <button type="button" data-alarm-type="fixed" aria-pressed="false">固定时间</button>
                                <button type="button" data-alarm-type="hourly" aria-pressed="false">整点报时</button>
                                <button type="button" data-alarm-type="interval" aria-pressed="false">间隔提醒</button>
                            </div>
                        </div>
                        <div class="alarm-input-group" id="timeInputGroup">
                            <span class="alarm-label" id="timeInputLabel">倒计时时长</span>
                            <input type="time" id="alarmTimeInput" class="alarm-input is-initially-hidden" value="09:00" aria-label="执行时间">
                            <div id="countdownInputs" class="alarm-countdown-inputs">
                                <label class="alarm-duration-field"><input type="number" id="countdownHours" class="alarm-input alarm-input--small" min="0" max="23" step="1" value="0" aria-label="倒计时小时"><span>小时</span></label>
                                <span class="alarm-time-sep" aria-hidden="true">:</span>
                                <label class="alarm-duration-field"><input type="number" id="countdownMinutes" class="alarm-input alarm-input--small" min="0" max="59" step="1" value="5" aria-label="倒计时分钟"><span>分钟</span></label>
                                <span class="alarm-time-sep" aria-hidden="true">:</span>
                                <label class="alarm-duration-field"><input type="number" id="countdownSeconds" class="alarm-input alarm-input--small" min="0" max="59" step="1" value="0" aria-label="倒计时秒数"><span>秒钟</span></label>
                            </div>
                            <div class="alarm-quick-presets" id="alarmQuickPresets" role="group" aria-label="快捷时长">
                                <button type="button" data-duration="300" aria-pressed="true">5 分钟</button>
                                <button type="button" data-duration="900" aria-pressed="false">15 分钟</button>
                                <button type="button" data-duration="1500" aria-pressed="false">25 分钟</button>
                                <button type="button" data-duration="3600" aria-pressed="false">1 小时</button>
                            </div>
                            <div id="intervalInputs" class="alarm-interval-inputs is-initially-hidden">
                                <span class="alarm-interval-text">每隔</span>
                                <input type="number" id="intervalValue" class="alarm-input alarm-input--small" min="1" max="999" step="1" value="30" aria-label="提醒间隔">
                                <div class="alarm-select-wrap alarm-select-wrap--compact" data-custom-select="intervalUnit">
                                    <select id="intervalUnit" class="alarm-select-native" aria-label="间隔单位" tabindex="-1">
                                        <option value="minutes">分钟</option>
                                        <option value="hours">小时</option>
                                    </select>
                                    <button type="button" id="intervalUnitTrigger" class="alarm-select-trigger alarm-select-trigger--compact"
                                        aria-haspopup="listbox" aria-expanded="false" aria-controls="intervalUnitMenu" aria-label="间隔单位">
                                        <span class="alarm-select-trigger__title">分钟</span>
                                        <i class="ri-arrow-down-s-line alarm-select-trigger__chevron" aria-hidden="true"></i>
                                    </button>
                                    <div id="intervalUnitMenu" class="alarm-select-menu alarm-select-menu--compact" role="listbox" aria-label="间隔单位" hidden>
                                        <button type="button" class="alarm-select-option is-selected" role="option" data-value="minutes" aria-selected="true">
                                            <span class="alarm-select-option__body"><span class="alarm-select-option__title">分钟</span></span>
                                            <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" class="alarm-select-option" role="option" data-value="hours" aria-selected="false">
                                            <span class="alarm-select-option__body"><span class="alarm-select-option__title">小时</span></span>
                                            <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                        </button>
                                    </div>
                                </div>
                                <span class="alarm-interval-text">提醒一次</span>
                            </div>
                            <p id="alarmHourlyHint" class="alarm-helper is-initially-hidden">在所选日期，每个整点准时提醒。</p>
                        </div>
                        <div class="alarm-input-group alarm-input-group--action">
                            <label class="alarm-label" id="alarmActionLabel" for="alarmActionTrigger">提醒方式</label>
                            <div class="alarm-select-wrap" data-custom-select="alarmActionType">
                                <select id="alarmActionType" class="alarm-select-native" aria-label="提醒方式" tabindex="-1">
                                    <option value="notify">消息通知</option>
                                    <option value="sound">播放提示音</option>
                                    <option value="run">运行程序或脚本</option>
                                    <option value="shutdown">关闭电脑</option>
                                    <option value="lock">锁定屏幕</option>
                                </select>
                                <button type="button" id="alarmActionTrigger" class="alarm-select-trigger"
                                    aria-haspopup="listbox" aria-expanded="false" aria-controls="alarmActionMenu"
                                    aria-labelledby="alarmActionLabel alarmActionTriggerText">
                                    <span class="alarm-select-badge" data-action-tone="notify" aria-hidden="true">
                                        <i class="ri-alarm-line"></i>
                                    </span>
                                    <span class="alarm-select-trigger__text" id="alarmActionTriggerText">
                                        <span class="alarm-select-trigger__title">消息通知</span>
                                        <span class="alarm-select-trigger__desc">到时弹出桌面通知横幅</span>
                                    </span>
                                    <i class="ri-arrow-down-s-line alarm-select-trigger__chevron" aria-hidden="true"></i>
                                </button>
                                <div id="alarmActionMenu" class="alarm-select-menu" role="listbox" aria-labelledby="alarmActionLabel" hidden>
                                    <button type="button" class="alarm-select-option is-selected" role="option"
                                        data-value="notify" data-icon="ri-alarm-line" data-tone="notify" aria-selected="true">
                                        <span class="alarm-select-badge" data-action-tone="notify" aria-hidden="true"><i class="ri-alarm-line"></i></span>
                                        <span class="alarm-select-option__body">
                                            <span class="alarm-select-option__title">消息通知</span>
                                            <span class="alarm-select-option__desc">到时弹出桌面通知横幅</span>
                                        </span>
                                        <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                    </button>
                                    <button type="button" class="alarm-select-option" role="option"
                                        data-value="sound" data-icon="ri-music-2-line" data-tone="sound" aria-selected="false">
                                        <span class="alarm-select-badge" data-action-tone="sound" aria-hidden="true"><i class="ri-music-2-line"></i></span>
                                        <span class="alarm-select-option__body">
                                            <span class="alarm-select-option__title">播放提示音</span>
                                            <span class="alarm-select-option__desc">播放内置音乐铃声或本地音频</span>
                                        </span>
                                        <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                    </button>
                                    <button type="button" class="alarm-select-option" role="option"
                                        data-value="run" data-icon="ri-terminal-box-line" data-tone="run" aria-selected="false">
                                        <span class="alarm-select-badge" data-action-tone="run" aria-hidden="true"><i class="ri-terminal-box-line"></i></span>
                                        <span class="alarm-select-option__body">
                                            <span class="alarm-select-option__title">运行程序或脚本</span>
                                            <span class="alarm-select-option__desc">自动启动指定可执行文件或脚本</span>
                                        </span>
                                        <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                    </button>
                                    <button type="button" class="alarm-select-option" role="option"
                                        data-value="lock" data-icon="ri-lock-2-line" data-tone="lock" aria-selected="false">
                                        <span class="alarm-select-badge" data-action-tone="lock" aria-hidden="true"><i class="ri-lock-2-line"></i></span>
                                        <span class="alarm-select-option__body">
                                            <span class="alarm-select-option__title">锁定屏幕</span>
                                            <span class="alarm-select-option__desc">到时立即锁定当前系统桌面</span>
                                        </span>
                                        <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                    </button>
                                    <div class="alarm-select-divider" role="separator" aria-hidden="true"></div>
                                    <button type="button" class="alarm-select-option alarm-select-option--danger" role="option"
                                        data-value="shutdown" data-icon="ri-computer-line" data-tone="shutdown" aria-selected="false">
                                        <span class="alarm-select-badge" data-action-tone="shutdown" aria-hidden="true"><i class="ri-computer-line"></i></span>
                                        <span class="alarm-select-option__body">
                                            <span class="alarm-select-option__title">关闭电脑</span>
                                            <span class="alarm-select-option__desc">定时关机，请提前保存工作文件</span>
                                        </span>
                                        <i class="ri-check-line alarm-select-option__check" aria-hidden="true"></i>
                                    </button>
                                </div>
                            </div>
                        </div>
                        <div id="actionConfigArea" class="alarm-action-config"></div>
                        <div class="alarm-input-group is-initially-hidden" id="repeatSettingsGroup">
                            <div class="alarm-repeat-options">
                                <label class="alarm-checkbox-label"><span>按周重复</span><input type="checkbox" id="repeatEnabled" checked role="switch"></label>
                                <div id="repeatDaysGroup" class="alarm-repeat-days" role="group" aria-label="重复日期">
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="1" checked aria-label="星期一"><span>一</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="2" checked aria-label="星期二"><span>二</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="3" checked aria-label="星期三"><span>三</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="4" checked aria-label="星期四"><span>四</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="5" checked aria-label="星期五"><span>五</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="6" checked aria-label="星期六"><span>六</span></label>
                                    <label class="alarm-day-checkbox"><input type="checkbox" name="repeatDay" value="0" checked aria-label="星期日"><span>日</span></label>
                                </div>
                            </div>
                        </div>
                        <p id="alarmFormStatus" class="alarm-form-status" role="status" aria-live="polite"></p>
                        <div class="alarm-form-actions">
                            <button id="addTaskBtn" class="alarm-btn-add" type="submit"><i class="ri-add-line" aria-hidden="true"></i><span>创建提醒</span></button>
                            <button id="cancelAlarmEditBtn" class="alarm-cancel-edit is-initially-hidden" type="button">取消编辑</button>
                        </div>
                    </form>
                </section>

                <section class="alarm-list-section" aria-labelledby="alarmListTitle">
                    <div class="alarm-instant" role="group" aria-label="一键计时，到时发送消息通知">
                        <strong><i class="ri-flashlight-line" aria-hidden="true"></i>一键计时</strong>
                        ${[5, 15, 25].map(minutes => `<button type="button" data-instant-minutes="${minutes}" title="启动 ${minutes} 分钟倒计时，到时发送消息通知"><i class="ri-play-line" aria-hidden="true"></i>${minutes} 分钟</button>`).join('')}
                    </div>
                    <div class="alarm-list-toolbar">
                        <div><h2 class="alarm-panel-title" id="alarmListTitle">我的提醒</h2><p id="alarmTaskSummary" class="alarm-panel-subtitle">还没有提醒，开始安排吧。</p></div>
                        <div class="alarm-filter-tabs" role="group" aria-label="筛选提醒">
                            <button type="button" data-filter="all" aria-pressed="true">全部</button>
                            <button type="button" data-filter="active" aria-pressed="false">进行中</button>
                            <button type="button" data-filter="paused" aria-pressed="false">已暂停</button>
                            <button type="button" data-filter="completed" aria-pressed="false">已结束</button>
                        </div>
                    </div>
                    <div class="alarm-list-panel" id="taskListPanel"></div>
                    <p class="alarm-list-footnote">拖动左侧手柄排序，或选中手柄后按 ↑ ↓。</p>
                </section>
            </div>
        </div>
    `;
}
