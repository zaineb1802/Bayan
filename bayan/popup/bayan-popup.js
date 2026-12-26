// Bayan — toolbar popup entry points (practice by reciting or by writing, settings link).
(function () {
  'use strict';

  const footer = document.createElement('div');
  footer.className = 'bayan-popup';
  function practiceButton(label, mode, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ target: 'bayan-sw', type: 'bayan:practice-now', mode });
      window.close();
    });
    return button;
  }
  const practice = practiceButton('Practice Quran recitation', 'recite');
  // Same practice, typed instead of spoken (no microphone needed).
  const write = practiceButton("Practice, can't recite", 'write', 'secondary');
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'link';
  settings.textContent = 'Settings';
  settings.addEventListener('click', () => chrome.runtime.openOptionsPage());
  footer.append(practice, write, settings);
  document.querySelector('.container').append(footer);
})();
