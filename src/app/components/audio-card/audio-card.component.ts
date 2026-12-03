import { Component, EventEmitter, Input, OnDestroy, Output } from '@angular/core';
import { attachmentMimeType } from '../../utils/attachments';

// Eine Sprachnotiz als Einheit: Abspielen, Zeitleiste, Herunterladen, Löschen und
// Transkribieren in einer Karte. Die Datei wird erst beim ersten Abspielen geladen.
@Component({
  selector: 'app-audio-card',
  templateUrl: './audio-card.component.html',
  styleUrls: ['./audio-card.component.scss'],
  standalone: false
})
export class AudioCardComponent implements OnDestroy {
  @Input() label = '';
  @Input() fileName = 'recording.webm';
  @Input() source: unknown;
  @Input() loader!: (source: any) => Promise<Blob>;
  /** Text der laufenden Transkription (leer = keine). */
  @Input() status = '';
  @Input() canTranscribe = true;
  @Input() canDownload = true;
  @Input() canRemove = true;
  @Output() download = new EventEmitter<Event>();
  @Output() remove = new EventEmitter<Event>();
  @Output() transcribe = new EventEmitter<Event>();

  playing = false;
  loading = false;
  failed = false;
  current = 0;
  duration = 0;
  private audio?: HTMLAudioElement;
  private url?: string;

  async toggle(event?: Event) {
    event?.stopPropagation();
    if (this.loading) return;
    if (!this.audio) {
      this.loading = true;
      this.failed = false;
      try {
        const blob = await this.loader(this.source);
        const type = attachmentMimeType(this.fileName, blob.type === 'application/octet-stream' ? '' : blob.type);
        this.url = URL.createObjectURL(new Blob([blob], { type }));
        this.attach(new Audio(this.url));
      } catch {
        this.failed = true;
        return;
      } finally {
        this.loading = false;
      }
    }
    const audio = this.audio!;
    if (audio.paused) await audio.play().catch(() => { this.failed = true; });
    else audio.pause();
  }

  private attach(audio: HTMLAudioElement) {
    this.audio = audio;
    audio.addEventListener('loadedmetadata', () => {
      if (audio.duration !== Infinity) { this.duration = audio.duration; return; }
      // Aufnahmen aus MediaRecorder haben keine Länge im Kopf: ans Ende springen, dann ist sie bekannt.
      const settle = () => {
        audio.removeEventListener('timeupdate', settle);
        this.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
        audio.currentTime = 0;
      };
      audio.addEventListener('timeupdate', settle);
      audio.currentTime = 1e101;
    });
    audio.addEventListener('timeupdate', () => { if (!this.settling(audio)) this.current = audio.currentTime; });
    audio.addEventListener('play', () => { this.playing = true; });
    audio.addEventListener('pause', () => { this.playing = false; });
    audio.addEventListener('ended', () => { this.playing = false; this.current = 0; audio.currentTime = 0; });
  }

  private settling(audio: HTMLAudioElement) {
    return audio.currentTime > 1e6;
  }

  seek(event: Event) {
    event.stopPropagation();
    if (!this.audio) return;
    this.audio.currentTime = Number((event.target as HTMLInputElement).value);
    this.current = this.audio.currentTime;
  }

  format(seconds: number) {
    const whole = Math.max(0, Math.floor(seconds || 0));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  }

  ngOnDestroy() {
    this.audio?.pause();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
