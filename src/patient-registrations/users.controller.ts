import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CheckPhoneQueryDto, CreateUserDto, SearchUserQueryDto } from './dto/user.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('Users')
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('check-phone')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check if a mobile number already exists in the User collection',
    description:
      'Returns whether a user with the provided mobile number is already registered, along with their basic user summary and latest registration if present.',
  })
  @ApiQuery({ name: 'phone', required: true, example: '9876543210' })
  @ApiResponse({ status: 200, description: 'Phone check completed.' })
  checkPhone(@Query() query: CheckPhoneQueryDto) {
    return this.usersService.checkPhone(query.phone);
  }

  @Get('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Search existing user by Patient ID or mobile number',
  })
  @ApiQuery({ name: 'identifier', required: true, example: '9876543210' })
  @ApiResponse({ status: 200, description: 'Matching users and latest patient details returned.' })
  async search(@Query() query: SearchUserQueryDto) {
    const users = await this.usersService.searchByIdentifier(query.identifier);
    return Promise.all(
      users.map(async (user) => ({
        user: this.usersService.toUserSummary(user),
        latestRegistration: await this.usersService.getLatestRegistrationForUser(user),
      })),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a new user profile',
    description: 'Creates a basic user record with unique mobile number and generated Patient ID.',
  })
  @ApiResponse({ status: 201, description: 'User created successfully.' })
  @ApiResponse({ status: 409, description: 'This mobile number is already registered.' })
  async create(@Body() dto: CreateUserDto) {
    const user = await this.usersService.createUser(dto);
    return this.usersService.toUserSummary(user);
  }
}
