import { useEffect } from 'react'
import { formatAuec } from '../lib/optimizer'
import { actionMarkKey, missionCustomStopLabel } from '../lib/routeGroups'
import type { Mission, RouteLocationGroup } from '../types'

interface Props {
  mission: Mission
  groups: RouteLocationGroup[]
  doneActions: ReadonlySet<string>
  completed: boolean
  readOnly: boolean
  canEdit: boolean
  onToggleAction: (groupIndex: number, actionIndex: number) => void
  onEdit: () => void
  onClose: () => void
}

/** One mission's cargo, opened from a mission tag. */
export function MissionPopup({
  mission,
  groups,
  doneActions,
  completed,
  readOnly,
  canEdit,
  onToggleAction,
  onEdit,
  onClose,
}: Props) {
  useEffect(() => {
    document.body.classList.add('modal-open')
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.classList.remove('modal-open')
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const actions = groups.flatMap((group, groupIndex) =>
    group.actions.flatMap((action, actionIndex) =>
      action.missionId === mission.id
        ? [
            {
              groupIndex,
              actionIndex,
              locationName: group.locationName,
              kind: action.kind,
              commodity: action.commodity || mission.commodity || 'Cargo',
              scu: Math.abs(action.cargoDelta),
            },
          ]
        : [],
    ),
  )
  const planned = mission.objectives.flatMap((objective) =>
    (['pickups', 'dropoffs'] as const).flatMap((side) =>
      objective[side].map((stop, index) => ({
        key: `${objective.id}-${side}-${index}`,
        kind: side === 'pickups' ? 'Load' : 'Unload',
        commodity: objective.commodity || 'Cargo',
        scu: stop.scu,
        locationName: missionCustomStopLabel(mission, stop.locationId),
      })),
    ),
  )

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal panel mission-popup"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mission-popup-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head mission-popup-head">
          <div className="mission-popup-title">
            <span className="mission-code">{mission.code}</span>
            <h2 id="mission-popup-title">{mission.name || 'Mission'}</h2>
            {completed && <span className="tag mission-done-tag">Completed</span>}
          </div>
          <div className="panel-actions">
            <button
              type="button"
              className="ghost"
              disabled={!canEdit}
              onClick={onEdit}
              title={canEdit ? 'Edit mission' : 'Editing is locked'}
            >
              Edit
            </button>
            <button type="button" className="ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <p className="mission-popup-meta">
          {[
            mission.haulType,
            `${mission.totalScu} SCU`,
            mission.rewardAuec ? formatAuec(mission.rewardAuec) : '',
            `${mission.maxUnitScu} SCU max crate`,
            mission.giver,
            mission.rank,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>

        <h3 className="mission-popup-section">Cargo</h3>
        <ul className="mission-popup-items">
          {actions.length > 0
            ? actions.map((action) => {
                const marked = doneActions.has(
                  actionMarkKey(action.groupIndex, action.actionIndex),
                )
                return (
                  <li key={`${action.groupIndex}-${action.actionIndex}`}>
                    <label className={`mission-popup-item${marked ? ' is-done' : ''}`}>
                      <input
                        type="checkbox"
                        checked={marked}
                        disabled={readOnly}
                        onChange={() => onToggleAction(action.groupIndex, action.actionIndex)}
                      />
                      <span className="mission-popup-kind">
                        {action.kind === 'pickup' ? 'Load' : 'Unload'}
                      </span>
                      <span className="mission-popup-item-name">
                        {action.commodity} · {action.scu} SCU
                      </span>
                      <span className="mission-popup-stop">{action.locationName}</span>
                    </label>
                  </li>
                )
              })
            : planned.map((item) => (
                <li key={item.key}>
                  <div className="mission-popup-item">
                    <span className="mission-popup-kind">{item.kind}</span>
                    <span className="mission-popup-item-name">
                      {item.commodity} · {item.scu} SCU
                    </span>
                    <span className="mission-popup-stop">{item.locationName}</span>
                  </div>
                </li>
              ))}
        </ul>
        {!actions.length && (
          <p className="hint tight">
            {groups.length
              ? 'This mission is not on the current route.'
              : 'Calculate a route to mark this cargo done.'}
          </p>
        )}
      </div>
    </div>
  )
}
