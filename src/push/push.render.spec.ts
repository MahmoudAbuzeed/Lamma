import { renderPush } from './push.render';

describe('renderPush', () => {
  it('renders the kind in the recipient locale with the sender name', () => {
    expect(
      renderPush('en', { kind: 'friend_request', vars: { name: 'سارة' } }),
    ).toEqual({
      title: 'سارة wants to be your friend',
      body: 'Open the app to respond',
    });
    expect(
      renderPush('ar', {
        kind: 'invite',
        vars: { name: 'Omar' },
        bodyOverride: 'ليلة الجمعة',
      }),
    ).toEqual({
      title: 'Omar دعاك إلى غرفة',
      body: 'ليلة الجمعة',
    });
  });

  it('falls back to "your friend" when the name is missing', () => {
    expect(
      renderPush('ar-EG', {
        kind: 'room_opened_by_friend',
        vars: { name: null },
      }).title,
    ).toBe('صاحبك فتح أوضة');
    expect(renderPush('en', { kind: 'friend_joined_app' }).title).toBe(
      'Your friend joined from your link',
    );
  });

  it('renders generic messages verbatim', () => {
    expect(
      renderPush('en', {
        kind: 'generic',
        vars: { title: 'Hi', body: 'There' },
      }),
    ).toEqual({
      title: 'Hi',
      body: 'There',
    });
  });
});
