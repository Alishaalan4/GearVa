import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type GarageServiceItem,
  createGarageServiceSchema,
  updateGarageServiceSchema,
} from '@gearva/contracts';
import { createZodDto } from 'nestjs-zod';
import { Audit } from '../../audit/audit.decorator';
import { AdminGuard } from '../admin.guard';
import { AdminGarageServicesService } from './admin-garage-services.service';

class CreateGarageServiceDto extends createZodDto(createGarageServiceSchema) {}
class UpdateGarageServiceDto extends createZodDto(updateGarageServiceSchema) {}

/** Step 7.28: services only this garage offers. Any admin reads; super admins change. */
@Controller('admin/v1/garages/:garageId/service-types')
@UseGuards(AdminGuard)
export class AdminGarageServicesController {
  constructor(private readonly services: AdminGarageServicesService) {}

  @Get()
  list(@Param('garageId', ParseUUIDPipe) garageId: string): Promise<GarageServiceItem[]> {
    return this.services.list(garageId);
  }

  @Post()
  @Audit('admin.garage_service.create', 'service_type')
  create(
    @Param('garageId', ParseUUIDPipe) garageId: string,
    @Body() body: CreateGarageServiceDto,
  ): Promise<GarageServiceItem> {
    return this.services.create(garageId, body);
  }

  @Patch(':serviceTypeId')
  @Audit('admin.garage_service.update', 'service_type')
  update(
    @Param('garageId', ParseUUIDPipe) garageId: string,
    @Param('serviceTypeId', ParseUUIDPipe) serviceTypeId: string,
    @Body() body: UpdateGarageServiceDto,
  ): Promise<GarageServiceItem> {
    return this.services.update(garageId, serviceTypeId, body);
  }
}
