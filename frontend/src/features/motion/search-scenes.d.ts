export function mountSearchScene(host:HTMLElement, theme:'black'|'white'): {
  setViewing(stage:string,outcome:string,enabled:boolean,reduced:boolean):void
  beginExit(duration:number,enabled:boolean):void
  destroy():void
}
