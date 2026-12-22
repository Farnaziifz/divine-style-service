import { BadRequestException } from '@nestjs/common';
import { SnappSearchController } from './snapp-search.controller';

describe('Snapp Search feed transport', () => {
  const feed = jest.fn().mockResolvedValue({ products: [] });
  const controller = new SnappSearchController({ feed } as any);
  beforeEach(() => feed.mockClear());

  it('accepts GET parameters and forwards POST filters with body precedence', async () => {
    await controller.get({ page: '2', size: '100' });
    expect(feed).toHaveBeenLastCalledWith({ page: '2', size: '100' });
    await controller.post({ page: 3, products: '4076' }, { page: '1' });
    expect(feed).toHaveBeenLastCalledWith({ page: 3, products: '4076' });
  });

  it.each([null, [], 'invalid'])(
    'rejects non-object POST bodies: %j',
    (body) => {
      expect(() => controller.post(body, {})).toThrow(BadRequestException);
      expect(feed).not.toHaveBeenCalled();
    },
  );
});
