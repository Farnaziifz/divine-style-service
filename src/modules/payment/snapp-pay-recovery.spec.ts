import { SnappPayService } from './snapp-pay.service';

function service() {
  const gateway = Object.create(SnappPayService.prototype) as SnappPayService;
  jest.spyOn(gateway, 'isMockMode').mockReturnValue(false);
  const verify = jest.spyOn(gateway, 'verify');
  const settle = jest.spyOn(gateway, 'settle');
  const status = jest.spyOn(gateway, 'getStatus');
  return { gateway, verify, settle, status };
}

describe('Snapp Pay verify and settle recovery', () => {
  it('checks status after verify timeout and settles a verified payment', async () => {
    const { gateway, verify, settle, status } = service();
    verify.mockRejectedValueOnce(new Error('timeout'));
    status.mockResolvedValueOnce({ transactionId: '1', status: 'VERIFY' });
    settle.mockResolvedValueOnce(undefined);
    await gateway.verifyAndSettle('token');
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('accepts a settled status after verify loses its response', async () => {
    const { gateway, verify, settle, status } = service();
    verify.mockRejectedValueOnce(new Error('timeout'));
    status.mockResolvedValueOnce({ transactionId: '1', status: 'SETTLE' });
    await gateway.verifyAndSettle('token');
    expect(settle).not.toHaveBeenCalled();
  });

  it('retries settle only while remote status remains verified', async () => {
    const { gateway, settle, status } = service();
    settle.mockRejectedValueOnce(new Error('false response')).mockResolvedValueOnce(undefined);
    status.mockResolvedValueOnce({ transactionId: '1', status: 'VERIFY' });
    await gateway.settleVerified('token');
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it('accepts settled status when settle response is lost', async () => {
    const { gateway, settle, status } = service();
    settle.mockRejectedValueOnce(new Error('timeout'));
    status.mockResolvedValueOnce({ transactionId: '1', status: 'SETTLE' });
    await gateway.settleVerified('token');
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('does not finalize or retry settle after another status', async () => {
    const { gateway, settle, status } = service();
    settle.mockRejectedValueOnce(new Error('false response'));
    status.mockResolvedValueOnce({ transactionId: '1', status: 'PENDING' });
    await expect(gateway.settleVerified('token')).rejects.toThrow('false response');
    expect(settle).toHaveBeenCalledTimes(1);
  });
});
