import { Injectable, MessageEvent } from '@nestjs/common';
import { interval, map, merge, Observable, Subject } from 'rxjs';
import type { PatientRegistration } from '../patient-registrations/entities/patient-registration.entity.js';

export interface RegistrationEventPayload {
  id: string;
  patientId: number | string;
  name: string;
  title?: string;
  phone?: string;
  date: string;
  time: string;
  isConsultation: boolean;
}

@Injectable()
export class RegistrationEventsService {
  private readonly subject = new Subject<RegistrationEventPayload>();

  readonly events$: Observable<MessageEvent> = merge(
    this.subject.asObservable().pipe(
      map((data): MessageEvent => ({
        type: 'registration',
        data,
      })),
    ),
    interval(25_000).pipe(
      map((): MessageEvent => ({
        type: 'heartbeat',
        data: { ts: Date.now() },
      })),
    ),
  );

  emitRegistration(record: PatientRegistration, isConsultation: boolean): void {
    this.subject.next({
      id: record._id.toHexString(),
      patientId: record.patientId ?? record._id.toHexString(),
      name: record.patientIdentity.name,
      title: record.patientIdentity.title,
      phone: record.patientIdentity.phone,
      date: record.registrationTimestamp.date,
      time: record.registrationTimestamp.time,
      isConsultation,
    });
  }
}
