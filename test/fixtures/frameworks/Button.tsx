export const Button = ({ active }) => <button className={cn("p-2 p-4", active && "font-xl")}>a</button>;
export const Tab = ({ on }) => <a className={on ? "mt-2" : "mt-4"}>tab</a>;
export const chip = cva("px-2 rounded-full", { variants: { size: { sm: "text-sm", lg: "text-lg" } } });
export const Note = () => <b className={cn(/* don't */ "p-2 p-4")}>a comment's quote opens no string</b>;
export const Row = () => <b className={cn(
  "m-2", // don't shrink
  "m-2 m-4",
)}>row</b>;
export const Sized = ({ size }) => <b className={cn("p-2", "text-" + size)}>half a name joined with +</b>;
