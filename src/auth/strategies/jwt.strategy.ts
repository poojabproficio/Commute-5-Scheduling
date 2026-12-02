
import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';

import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { ConfigService } from '@nestjs/config';

import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { User } from '../../user/entities/user.entity.js';
import { UserCampus } from '../../user/entities/user-campus.entity.js';
import { Role } from '../../role/entities/role.entity.js';
import { PasswordPolicy } from '../../password-policy/entities/password-policy.entity.js';
import { Employee } from '../../Employee/entities/employee.entity.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly configService: ConfigService,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(UserCampus)
    private readonly userCampusRepository: Repository<UserCampus>,

    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,

    @InjectRepository(PasswordPolicy)
    private readonly passwordPolicyRepository: Repository<PasswordPolicy>,

    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('JWT_SECRET') ??
        (() => {
          throw new Error('JWT_SECRET is not configured');
        })(),
    });
  }

  async validate(payload: any) {
    // =====================================================
    // COMMON TOKEN VALIDATION
    // =====================================================

    if (
      !Number.isInteger(payload.sub) ||
      !Number.isInteger(payload.campusId)
    ) {
      throw new UnauthorizedException('Invalid token payload');
    }

    // =====================================================
    // EMPLOYEE LOGIN TOKEN VALIDATION
    // =====================================================

    if (payload.accountType === 'EMPLOYEE') {
      if (
        typeof payload.employeeId !== 'string' ||
        !Number.isInteger(payload.tokenVersion)
      ) {
        throw new UnauthorizedException('Invalid employee token');
      }

      const employee = await this.employeeRepository.findOne({
        where: {
          id: payload.sub,
          employeeId: payload.employeeId,
          campus: {
            id: payload.campusId,
          },
          deleted_at: IsNull(),
        },
        relations: {
          campus: true,
        },
      });

      if (!employee) {
        throw new UnauthorizedException('Employee not found');
      }

      if (employee.tokenVersion !== payload.tokenVersion) {
        throw new UnauthorizedException('Token is no longer valid');
      }

      return {
        sub: employee.id,
        employeeId: employee.employeeId,
        username: employee.employeeId,
        campusId: employee.campus.id,
        accountType: 'EMPLOYEE',
        tokenVersion: employee.tokenVersion,
        purpose: payload.purpose,
      };
    }

    // =====================================================
    // NORMAL USER LOGIN TOKEN VALIDATION
    // =====================================================

    const user = await this.userRepository.findOne({
      where: {
        id: payload.sub,
        isActive: true,
        deleted_at: IsNull(),
      },
      relations: {
        campus: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found or inactive');
    }

    if (user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedException('Token is no longer valid');
    }

    // =====================================================
    // VERIFY USER CAMPUS MEMBERSHIP
    // =====================================================

    const membership = await this.userCampusRepository.findOne({
      where: {
        userId: user.id,
        campusId: payload.campusId,
        deleted_at: IsNull(),
      },
    });

    if (!membership) {
      throw new ForbiddenException(
        'User does not belong to this campus',
      );
    }

    // =====================================================
    // VERIFY ROLE
    // =====================================================

    const role = await this.roleRepository.findOne({
      where: {
        id: membership.roleId,
        deleted_at: IsNull(),
      },
    });

    if (!role) {
      throw new UnauthorizedException('Role not found');
    }

    if (payload.roleCode && role.roleCode !== payload.roleCode) {
      throw new UnauthorizedException('Invalid role in token');
    }

    // =====================================================
    // PASSWORD EXPIRY VALIDATION
    // =====================================================

    if (
      payload.purpose === 'ACCESS' &&
      role.roleCode !== 'SUPPORT'
    ) {
      const policy = await this.passwordPolicyRepository.findOne({
        where: {
          campusId: user.campus.id,
          deleted_at: IsNull(),
        },
      });

      const expiryDays = policy?.passwordExpiryDays ?? 0;

      if (expiryDays > 0 && user.passwordChangedAt) {
        const expiresAt = new Date(user.passwordChangedAt);

        expiresAt.setUTCDate(
          expiresAt.getUTCDate() + expiryDays,
        );

        if (expiresAt.getTime() <= Date.now()) {
          throw new ForbiddenException({
            message: 'Password has expired. Please change your password.',
            code: 'PASSWORD_EXPIRED',
          });
        }
      }
    }

    // =====================================================
    // RETURN VERIFIED USER
    // =====================================================

    return {
      sub: user.id,
      username: user.username,
      email: user.email,
      roleId: role.id,
      roleCode: role.roleCode,
      campusId: membership.campusId,
      tokenVersion: user.tokenVersion,
      purpose: payload.purpose,
    };
  }
}
