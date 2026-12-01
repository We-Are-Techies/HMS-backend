import { AdminModule } from '../admin/admin.module.js';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PatientRegistration } from './entities/patient-registration.entity.js';
import { PatientIdCounter } from './entities/patient-id-counter.entity.js';
import { User } from './entities/user.entity.js';
import { UserRecord } from './entities/user-record.entity.js';
import { PatientRegistrationsService } from './patient-registrations.service.js';
import { PatientRegistrationsController } from './patient-registrations.controller.js';
import { UsersService } from './users.service.js';
import { UsersController } from './users.controller.js';

@Module({
  imports: [
    AdminModule,
    TypeOrmModule.forFeature([PatientRegistration, PatientIdCounter, User, UserRecord]),
  ],
  controllers: [PatientRegistrationsController, UsersController],
  providers: [PatientRegistrationsService, UsersService],
  exports: [PatientRegistrationsService, UsersService],
})
export class PatientRegistrationsModule { }
