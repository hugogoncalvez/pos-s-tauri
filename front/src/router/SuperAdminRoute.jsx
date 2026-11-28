import { useContext } from 'react';
import { Navigate } from 'react-router-dom';
import PropTypes from 'prop-types';
import { AuthContext } from '../context/AuthContext';

export const SuperAdminRoute = ({ children }) => {
    const { isAuthenticated, usuario } = useContext(AuthContext);

    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }

    if (Number(usuario?.id) !== 1) {
        return <Navigate to="/unauthorized" replace />;
    }

    return children;
};

SuperAdminRoute.propTypes = {
    children: PropTypes.node.isRequired
};
