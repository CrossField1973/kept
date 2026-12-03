import { Directive, ElementRef, Input } from '@angular/core';

// Setzt die blob:-URL einer eigenen Aufnahme direkt am Audio-Element. Angulars
// URL-Bereinigung würde blob: sonst zu "unsafe:" machen; die URL stammt hier
// ausschließlich aus URL.createObjectURL der App.
@Directive({ selector: 'audio[appBlobSrc]', standalone: false })
export class BlobAudioSrcDirective {
  constructor(private element: ElementRef<HTMLAudioElement>) {}

  @Input() set appBlobSrc(url: string | null | undefined) {
    if (url) this.element.nativeElement.src = url;
    else this.element.nativeElement.removeAttribute('src');
  }
}
