import { SnappPayApiError, SnappPayService } from './snapp-pay.service';

describe('Snapp Pay support diagnostics', () => {
  it('includes the sent return URL and upstream rejection without exposing tokens or mobile', async () => {
    const service = new SnappPayService({} as any);
    jest.spyOn(service, 'isMockMode').mockReturnValue(false);
    jest.spyOn(service as any, 'baseUrl').mockReturnValue('https://api.snapppay.ir');
    jest.spyOn(service as any, 'getAccessToken').mockResolvedValue('private-bearer');
    jest.spyOn(service as any, 'timedFetch').mockResolvedValue({
      status: 403,
      ok: false,
      json: async () => ({
        successful: false,
        errorData: { errorCode: 1051, message: 'Invalid return URL', data: null },
        access_token: 'private-response-token',
      }),
    });
    const request = service.requestPaymentToken({
      payload: { amount: 7107500, discountAmount: 0, externalSourceAmount: 0, cartList: [] },
      mobile: '989121234567',
      returnURL: 'https://api.d-style.ir/payments/snapppay/callback',
      transactionId: '123456789',
    });
    const error = await request.catch(e => e);
    expect(error).toBeInstanceOf(SnappPayApiError);
    expect(error.getResponse()).toMatchObject({
      message: 'Invalid return URL', errorCode: 1051, statusCode: 400,
      snappPay: {
        request: {
          method: 'POST', url: 'https://api.snapppay.ir/api/online/payment/v1/token',
          body: { amount: 7107500, returnURL: 'https://api.d-style.ir/payments/snapppay/callback', mobile: '[REDACTED]' },
        },
        response: { status: 403, body: { errorData: { errorCode: 1051 } } },
      },
    });
    const serialized = JSON.stringify(error.getResponse());
    for (const secret of ['private-bearer', 'private-response-token', '989121234567']) {
      expect(serialized).not.toContain(secret);
    }
  });
});
