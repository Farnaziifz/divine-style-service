import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

describe('ClosetImageService when sharp cannot load', () => {
  afterEach(() => {
    jest.dontMock('sharp');
    jest.resetModules();
  });

  it('imports without loading sharp, and reports unavailable instead of invalid image', async () => {
    jest.doMock('sharp', () => {
      throw new Error('Unsupported CPU: Prebuilt binaries for Linux x64 require v2 microarchitecture');
    });
    // اگر import به sharp دست بزند، همین خط می‌افتد
    const { ClosetImageService } = await import('./closet-image.service');
    const service = new ClosetImageService({ get: () => undefined } as unknown as ConfigService);

    await expect(service.normalizeOriginal(Buffer.from('x'))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('still processes images when sharp works', async () => {
    const { ClosetImageService } = await import('./closet-image.service');
    const service = new ClosetImageService({ get: () => undefined } as unknown as ConfigService);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sharp = require('sharp') as typeof import('sharp').default;
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#c33' } }).png().toBuffer();

    const out = await service.normalizeOriginal(png);
    expect((await sharp(out).metadata()).format).toBe('webp');
    await expect(service.normalizeOriginal(Buffer.from('not an image'))).rejects.toThrow();
  });
});
