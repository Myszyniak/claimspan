import { CalendarDays, Edit3, Link2 } from 'lucide-react';
import type { EventTimelineEntry, ResearchWorkspace, Segment } from '../shared/types';

function dateRank(value: string): string {
  const match = value.match(/\d{4}(?:-\d{2})?(?:-\d{2})?/);
  return match?.[0] ?? `9999-${value.toLocaleLowerCase()}`;
}

export function EventTimelineView({ workspace, segments, onEdit }: { workspace: ResearchWorkspace; segments: Segment[]; onEdit: () => void }) {
  const events = [...workspace.events].sort((a, b) => dateRank(a.date).localeCompare(dateRank(b.date)) || a.title.localeCompare(b.title));
  const segmentLabels = new Map(segments.map((segment) => [segment.id, segment.label?.trim() || segment.title]));
  return <section className="event-timeline-view" aria-label="Event Timeline">
    <header><div><span className="eyebrow"><CalendarDays size={13}/> Project chronology</span><h2>Event Timeline</h2><p>Calendar events are independent from recording timecodes. Approximate and uncertain dates remain explicitly imprecise.</p></div><button className="button secondary compact" onClick={onEdit}><Edit3 size={13}/> Edit events</button></header>
    {events.length ? <div className="event-timeline-list">{events.map((event) => <EventCard key={event.id} event={event} cases={workspace} segmentLabels={segmentLabels}/>)}</div> : <div className="event-timeline-empty"><CalendarDays size={30}/><strong>No calendar events yet</strong><span>Create events manually or request unconfirmed suggestions from a Research Case.</span><button className="button primary" onClick={onEdit}>Create first event</button></div>}
  </section>;
}

function EventCard({ event, cases, segmentLabels }: { event: EventTimelineEntry; cases: ResearchWorkspace; segmentLabels: Map<string, string> }) {
  const caseLabels = event.caseIds.map((id) => cases.cases.find((item) => item.id === id)?.title ?? id);
  const evidence = [...event.segmentIds.map((id) => segmentLabels.get(id) ?? id), ...caseLabels];
  return <article className={`event-timeline-card confidence-${event.confidence}`}>
    <div className="event-timeline-marker"/><div className="event-timeline-date"><strong>{event.date}</strong>{event.endDate && <span>— {event.endDate}</span>}<small>{event.precision} · {event.confidence} confidence</small></div>
    <div className="event-timeline-copy"><div><h3>{event.title}</h3>{event.category && <span className="event-category">{event.category}</span>}{event.suggestion && !event.suggestion.confirmed && <span className="ai-suggestion-badge">Unconfirmed AI suggestion</span>}</div><p>{event.description || 'No description.'}</p>{evidence.length > 0 && <small className="event-evidence"><Link2 size={11}/> {evidence.join(' · ')}</small>}</div>
  </article>;
}
