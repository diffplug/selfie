// How much room an element has, as it changes.
import { useLayoutEffect, useState, type RefObject } from "react";
import type { Size } from "../shared/lineup.ts";

export function useRoom(element: RefObject<HTMLElement | null>): Size | null {
  const [room, setRoom] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const on = element.current!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = on;
      setRoom((was) => (was?.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(on);
    return () => observer.disconnect();
  }, []);
  return room;
}
