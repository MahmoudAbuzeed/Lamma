import { renderPush } from './push.render';

describe('room_call', () => {
  it("names the player and the room, in the reader's language", () => {
    const msg = {
      kind: 'room_call' as const,
      vars: { name: 'منى', room: 'القعدة' },
    };
    expect(renderPush('ar-EG', msg)).toEqual({
      title: 'منى مستنيك في القعدة',
      body: 'عايز يلعب دلوقتي. ادخل على طول.',
    });
    expect(renderPush('en', msg).title).toBe('منى is waiting in القعدة');
  });
});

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
    ).toBe('صاحبك فتح روم');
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
