import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  CreateBucketCommand,
  HeadBucketCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { v4 as uuidv4 } from 'uuid';
import { extname, join, resolve, sep } from 'path';
import { createReadStream } from 'fs';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { Readable } from 'stream';

const LOCAL_CONTENT_TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
};

@Injectable()
export class MinioService implements OnModuleInit {
  private s3Client: S3Client;
  private bucketName: string;
  /** فقط توسعهٔ محلی: STORAGE_DRIVER=local فایل‌ها را به‌جای MinIO در LOCAL_STORAGE_DIR می‌نویسد. */
  private readonly localDir: string | null;
  private readonly logger = new Logger(MinioService.name);

  constructor(private readonly configService: ConfigService) {
    this.localDir =
      this.configService.get<string>('STORAGE_DRIVER') === 'local'
        ? resolve(
            this.configService.get<string>('LOCAL_STORAGE_DIR') ??
              './.local-storage',
          )
        : null;

    this.bucketName = this.configService.get<string>(
      'MINIO_BUCKET_NAME',
      'divine-shop',
    );

    this.s3Client = new S3Client({
      endpoint: this.configService.get<string>(
        'MINIO_ENDPOINT',
        'http://127.0.0.1:9000',
      ),
      region: this.configService.get<string>('MINIO_REGION', 'us-east-1'),
      credentials: {
        accessKeyId: this.configService.get<string>(
          'MINIO_ACCESS_KEY',
          'minioadmin',
        ),
        secretAccessKey: this.configService.get<string>(
          'MINIO_SECRET_KEY',
          'minioadmin123',
        ),
      },
      forcePathStyle: true, // Required for MinIO
    });
  }

  async onModuleInit() {
    if (this.localDir) {
      await mkdir(this.localDir, { recursive: true });
      this.logger.warn(`Using LOCAL disk storage at ${this.localDir} (dev only)`);
      return;
    }
    await this.ensureBucketExists();
  }

  /** مسیر امن روی دیسک؛ جلوی path traversal را می‌گیرد. */
  private localPath(key: string): string {
    const full = resolve(join(this.localDir as string, key));
    if (!full.startsWith((this.localDir as string) + sep)) {
      throw new Error('invalid storage key');
    }
    return full;
  }

  async ensureBucketExists() {
    try {
      await this.s3Client.send(
        new HeadBucketCommand({ Bucket: this.bucketName }),
      );
      this.logger.log(`Bucket "${this.bucketName}" exists.`);
    } catch (error) {
      this.logger.warn(`Bucket "${this.bucketName}" not found. Creating...`);
      try {
        await this.s3Client.send(
          new CreateBucketCommand({ Bucket: this.bucketName }),
        );
        this.logger.log(`Bucket "${this.bucketName}" created successfully.`);
      } catch (createError) {
        this.logger.error(`Failed to create bucket: ${createError.message}`);
      }
    }
  }

  async uploadFile(
    file: Express.Multer.File,
    folder: string = 'products',
  ): Promise<string> {
    const fileExt = extname(file.originalname);
    return this.uploadBuffer(file.buffer, file.mimetype, folder, fileExt);
  }

  async uploadBuffer(
    buffer: Buffer,
    mimetype: string,
    folder: string,
    fileExt: string = '.png',
  ): Promise<string> {
    const fileName = `${folder}/${uuidv4()}${fileExt}`;

    if (this.localDir) {
      const target = this.localPath(fileName);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, buffer);
      return `/upload/${fileName}`;
    }

    try {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.bucketName,
          Key: fileName,
          Body: buffer,
          ContentType: mimetype,
          // ACL: ObjectCannedACL.public_read, // Optional: depends on MinIO policy
        }),
      );

      return `/upload/${fileName}`;
    } catch (error) {
      this.logger.error(`Failed to upload file: ${error.message}`);
      throw error;
    }
  }

  async getFileStream(
    key: string,
  ): Promise<{ stream: Readable; contentType: string }> {
    if (this.localDir) {
      const target = this.localPath(key);
      return {
        stream: createReadStream(target),
        contentType:
          LOCAL_CONTENT_TYPES[extname(key).toLowerCase()] ??
          'application/octet-stream',
      };
    }
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });
      const response = await this.s3Client.send(command);
      return {
        stream: response.Body as Readable,
        contentType: response.ContentType,
      };
    } catch (error) {
      this.logger.error(`Failed to get file: ${error.message}`);
      throw error;
    }
  }

  /** کل فایل را در حافظه می‌خواند (برای پردازش تصویر). `storedPath` همان مقدار `/upload/<folder>/<file>` است. */
  async getFileBuffer(storedPath: string): Promise<Buffer> {
    const key = storedPath.replace(/^\/?upload\//, '');
    if (this.localDir) return readFile(this.localPath(key));
    const { stream } = await this.getFileStream(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  /** حذف بی‌صدا؛ خطا فقط لاگ می‌شود چون حذف فایل نباید جریان اصلی را بشکند. */
  async deleteFile(storedPath: string): Promise<void> {
    const key = storedPath.replace(/^\/?upload\//, '');
    if (this.localDir) {
      await rm(this.localPath(key), { force: true });
      return;
    }
    try {
      await this.s3Client.send(
        new DeleteObjectCommand({ Bucket: this.bucketName, Key: key }),
      );
    } catch (error) {
      this.logger.warn(`Failed to delete file "${key}": ${error.message}`);
    }
  }
}
