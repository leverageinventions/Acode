import "./style.scss";
import logoSrc from "./logo.svg";

export default function Logo() {
	return <div className="logo" style={`--logo-image: url("${logoSrc}");`} />;
}
